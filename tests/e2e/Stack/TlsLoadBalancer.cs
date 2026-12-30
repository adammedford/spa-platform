using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using Gateway.TestHarness;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// The local stand-in for the internal ALB, as Chromium sees it: an HTTPS listener on loopback that
/// terminates TLS with a certificate for the app domain and hands each request to the gateway through
/// the harness's <see cref="LoadBalancerTransport"/>, which sets the forwarding headers the ALB sets.
///
/// <para>Why a real listener and not a Playwright route. A routed request is paused before Chromium's
/// network stack adds <c>Sec-Fetch-*</c> and <c>Origin</c>, so the gateway saw a login navigation with
/// no Fetch Metadata and refused it (observed on Chromium 153 while building this suite). Everything
/// the deployed tier is for (Fetch Metadata, the <c>__Host-</c> prefix, <c>SameSite</c>, the content
/// security policy) is applied in that stack, so the browser must make real requests.</para>
///
/// <para>Chromium resolves every app host to this listener through <c>--host-resolver-rules</c>, as
/// the tunnel and the hosts file do in the deployed tier, and trusts its certificate because the
/// context ignores certificate errors, as a local certificate authority does there
/// (docs/plan/05-infrastructure-and-cost.md). The origin is still <c>https</c>, which is what the
/// prefix and <c>Secure</c> rules test.</para>
///
/// <para>Every exchange is kept, body included, so F-05 and N-23 search exactly the bytes the browser
/// received. Nothing here writes a log line.</para>
/// </summary>
public sealed class TlsLoadBalancer : IAsyncDisposable
{
    private readonly WebApplication app;
    private readonly HttpMessageInvoker transport;
    private readonly List<Exchange> exchanges = [];
    private volatile Func<Uri, Uri?>? detour;
    private HttpClient? raw;
    private volatile Func<Uri, bool>? hold;
    private readonly List<Uri> held = [];
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, string> foreign = new(StringComparer.OrdinalIgnoreCase);
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, Uri> formAnswers = new(StringComparer.OrdinalIgnoreCase);
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, Uri> scriptAnswers = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<Uri> submitted = [];
    private readonly List<Exchange> foreignRequests = [];

    private TlsLoadBalancer(WebApplication app, HttpMessageInvoker transport)
    {
        this.app = app;
        this.transport = transport;
    }

    /// <summary>Where the listener is, e.g. <c>127.0.0.1:54321</c>, for Chromium's resolver rule.</summary>
    public string Endpoint { get; private set; } = "";

    /// <summary>The listener's certificate key, as Chromium's <c>--ignore-certificate-errors-spki-list</c> names one (<see cref="ForeignSites.Spki"/>).</summary>
    public string Spki { get; private set; } = "";

    /// <summary>Every exchange carried so far, oldest first.</summary>
    public IReadOnlyList<Exchange> Exchanges
    {
        get
        {
            lock (exchanges)
            {
                return [.. exchanges];
            }
        }
    }

    public static async Task<TlsLoadBalancer> StartAsync(Uri gateway, string domain, CancellationToken ct)
    {
        WebApplicationBuilder builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        X509Certificate2 certificate = SelfSigned(domain);
        builder.WebHost.ConfigureKestrel(kestrel =>
            kestrel.Listen(IPAddress.Loopback, 0, listen => listen.UseHttps(certificate)));

        WebApplication app = builder.Build();
        TlsLoadBalancer balancer = new(app, new HttpMessageInvoker(new LoadBalancerTransport(gateway)));
        app.Run(balancer.ForwardAsync);
        await app.StartAsync(ct);

        string address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        balancer.Endpoint = new Uri(address).Authority;
        balancer.Spki = ForeignSites.SpkiOf(certificate);
        return balancer;
    }

    private async Task ForwardAsync(HttpContext context)
    {
        HttpRequest request = context.Request;

        // The URL the browser asked for: its own host and port, which is what the transport writes into
        // Host and X-Forwarded-Port, and the request target as it arrived. Request.Path is decoded, and a
        // path the browser sent with %2e in it would reach the gateway as another path (N-10).
        string target = context.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpRequestFeature>()?.RawTarget
            ?? $"{request.PathBase}{request.Path}{request.QueryString}";
        Uri url = new($"https://{request.Host}{target}");
        using HttpRequestMessage message = new(new HttpMethod(request.Method), url);

        if (scriptAnswers.TryGetValue(url.Authority, out Uri? next))
        {
            // Another origin's answer to a page's script: its preflight names no header the script may
            // add, so a request carrying one the browser does not safelist never leaves the browser (#1193).
            context.Response.Headers.AccessControlAllowOrigin = request.Headers.Origin.ToString();
            if (HttpMethods.IsOptions(request.Method))
            {
                context.Response.Headers.AccessControlAllowMethods = HttpMethods.Post;
                context.Response.StatusCode = StatusCodes.Status204NoContent;
                return;
            }

            if (!HttpMethods.IsPost(request.Method))
            {
                context.Response.StatusCode = StatusCodes.Status405MethodNotAllowed; // Not an Errors row: a foreign endpoint's own answer.
                return;
            }

            lock (submitted)
            {
                submitted.Add(url);
            }

            context.Response.ContentType = "text/plain";
            await context.Response.WriteAsync(next.ToString(), context.RequestAborted);
            return;
        }

        if (HttpMethods.IsPost(request.Method) && formAnswers.TryGetValue(url.Authority, out Uri? after))
        {
            lock (submitted)
            {
                submitted.Add(url);
            }

            // The provider's answer to its login form: a redirect, as Cognito's managed login answers a
            // signed-in form with one to the callback (#1029).
            context.Response.StatusCode = StatusCodes.Status302Found;
            context.Response.Headers.Location = after.ToString();
            return;
        }

        if (foreign.TryGetValue(url.Authority, out string? page))
        {
            lock (foreignRequests)
            {
                foreignRequests.Add(new Exchange(request.Method, url, request.Headers.ToDictionary(header => header.Key, header => header.Value.ToString(), StringComparer.OrdinalIgnoreCase), StatusCodes.Status200OK, [], []));
            }

            context.Response.ContentType = "text/html";
            await context.Response.WriteAsync(page, context.RequestAborted);
            return;
        }

        if (hold is { } match && match(url))
        {
            lock (held)
            {
                held.Add(url);
            }

            context.Response.ContentType = "text/html";
            await context.Response.WriteAsync($"<!doctype html><title>{HeldTitle}</title>", context.RequestAborted);
            return;
        }

        if (detour?.Invoke(url) is { } elsewhere)
        {
            // Sent on before the gateway sees it, as a provider that shows a page of its own between the
            // authorization and the callback does (#1195).
            context.Response.StatusCode = StatusCodes.Status302Found;
            context.Response.Headers.Location = elsewhere.ToString();
            return;
        }

        using MemoryStream requestBody = new();
        await request.Body.CopyToAsync(requestBody, context.RequestAborted);
        if (requestBody.Length > 0 || request.ContentLength is not null)
        {
            message.Content = new ByteArrayContent(requestBody.ToArray());
        }

        Dictionary<string, string> sent = new(StringComparer.OrdinalIgnoreCase);
        foreach ((string name, Microsoft.Extensions.Primitives.StringValues values) in request.Headers)
        {
            sent[name] = values.ToString();
            if (name.Equals("Host", StringComparison.OrdinalIgnoreCase) || name.StartsWith(':'))
            {
                continue;
            }

            if (!message.Headers.TryAddWithoutValidation(name, (IEnumerable<string?>)values))
            {
                message.Content ??= new ByteArrayContent([]);
                message.Content.Headers.TryAddWithoutValidation(name, (IEnumerable<string?>)values);
            }
        }

        message.Headers.Host = request.Host.Value;

        using HttpResponseMessage response = await transport.SendAsync(message, context.RequestAborted);
        byte[] body = await response.Content.ReadAsByteArrayAsync(context.RequestAborted);

        context.Response.StatusCode = (int)response.StatusCode;
        List<KeyValuePair<string, string>> received = [];
        foreach ((string name, IEnumerable<string> values) in response.Headers.Concat(response.Content.Headers))
        {
            if (name.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase) || name.Equals("Connection", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            string[] list = [.. values];
            context.Response.Headers.Append(name, list);
            received.AddRange(list.Select(value => KeyValuePair.Create(name, value)));
        }

        lock (exchanges)
        {
            exchanges.Add(new Exchange(request.Method, url, sent, (int)response.StatusCode, received, body));
        }

        // Kestrel refuses any write to a 304 or a 204, an empty one too, and the refusal resets the browser's stream
        // (HttpProtocol.CanWriteResponseBody and HandleNonBodyResponseWrite,
        // https://github.com/dotnet/aspnetcore/blob/v10.0.0/src/Servers/Kestrel/Core/src/Internal/Http/HttpProtocol.cs).
        if (body.Length > 0)
        {
            await context.Response.Body.WriteAsync(body, context.RequestAborted);
        }
    }

    /// <summary>
    /// Answers every request whose URL matches, instead of passing it to the gateway, with a page that
    /// says it was held, until <see cref="Release"/>. This is how a test stops a login or a logout part
    /// way: a Playwright route cannot, because it sees only the first request of a redirect chain
    /// (https://playwright.dev/dotnet/docs/api/class-browsercontext#browser-context-route), and every
    /// hop of a login after the first is a redirect.
    /// </summary>
    public void Hold(Func<Uri, bool> match) => hold = match;

    /// <summary>
    /// Answers every request for <paramref name="origin"/> with <paramref name="html"/>, as a page some
    /// other party serves: a hostile sibling under the app domain, or a site elsewhere. It is served from
    /// here, on loopback like the apps, rather than fulfilled by a Playwright route: a fetch from a
    /// route-fulfilled page to an app host never left Chromium 153 while this suite was built, most
    /// likely refused by its local network access rules, which treat a page with no address of its own
    /// as public (https://developer.chrome.com/blog/local-network-access). That would hide the gateway's
    /// answer behind the browser's.
    /// </summary>
    public void ServeForeign(Uri origin, string html) => foreign[origin.Authority] = html;

    /// <summary>
    /// Serves <paramref name="html"/> for <paramref name="origin"/> as <see cref="ServeForeign"/> does,
    /// and answers a form posted to it with a redirect to <paramref name="after"/>: a provider's login
    /// form, whose submission sends the browser on (#1029). The test provider approves every
    /// authorization at once and shows no form of its own (fixtures/TestIdp).
    /// </summary>
    public void ServeForeignForm(Uri origin, string html, Uri after)
    {
        formAnswers[origin.Authority] = after;
        ServeForeign(origin, html);
    }

    /// <summary>
    /// Answers a script's POST to <paramref name="origin"/> with the URL <paramref name="next"/> as its
    /// body, as an endpoint a provider's login page calls from its script and then follows (#1193). It
    /// allows the caller's origin and names no request header, so the browser sends the POST only when it
    /// carries none beyond those CORS safelists (https://fetch.spec.whatwg.org/#cors-safelisted-request-header).
    /// Any other method it answers 405.
    /// </summary>
    public void AnswerForeignScript(Uri origin, Uri next) => scriptAnswers[origin.Authority] = next;

    /// <summary>Every request a <see cref="ServeForeign"/> page was served for, oldest first, with the headers the browser sent.</summary>
    public IReadOnlyList<Exchange> ForeignRequests
    {
        get
        {
            lock (foreignRequests)
            {
                return [.. foreignRequests];
            }
        }
    }

    /// <summary>The URLs a form was posted to on a <see cref="ServeForeignForm"/> origin or a script on an <see cref="AnswerForeignScript"/> one, oldest first.</summary>
    public IReadOnlyList<Uri> Submitted
    {
        get
        {
            lock (submitted)
            {
                return [.. submitted];
            }
        }
    }

    /// <summary>Passes every request to the gateway again.</summary>
    public void Release() => hold = null;

    /// <summary>The URLs answered by a <see cref="Hold"/>, oldest first.</summary>
    public IReadOnlyList<Uri> Held
    {
        get
        {
            lock (held)
            {
                return [.. held];
            }
        }
    }

    /// <summary>
    /// Answers each request <paramref name="to"/> gives a URL for with a redirect there, instead of
    /// passing it to the gateway; a request it gives null for goes on as before. This is how a test
    /// puts a provider's login form in a login's way (#1195): the test provider approves every
    /// authorization at once and shows no form of its own (fixtures/TestIdp), so the callback it
    /// redirects to is sent to a form first, whose answer names the same callback again. Null ends it.
    /// </summary>
    public void Detour(Func<Uri, Uri?>? to) => detour = to;

    /// <summary>The title of the page a held request is answered with.</summary>
    public const string HeldTitle = "held by the test";

    /// <summary>
    /// Sends a request to this listener over TLS the way a raw HTTP client in the deployed tier does
    /// through the tunnel: whatever the URL's host, the connection is to this listener, and the request
    /// carries exactly the headers given (no cookies, no Fetch Metadata, no redirects followed).
    /// </summary>
    public Task<HttpResponseMessage> SendRawAsync(HttpRequestMessage request) => SendRawCancellableAsync(request, TestContext.Current.CancellationToken);

    /// <inheritdoc cref="SendRawAsync(HttpRequestMessage)"/>
    public Task<HttpResponseMessage> SendRawCancellableAsync(HttpRequestMessage request, CancellationToken ct)
    {
        // The certificate is this run's own, trusted by no store, so the client trusts its key and no
        // other, as the browser context's SPKI list does.
        raw ??= RawClient.To(Endpoint, PinnedTo(Spki));
        return raw.SendAsync(request, ct);
    }

    /// <summary>
    /// A validation that accepts the certificate with this key (<see cref="ForeignSites.SpkiOf"/>) and
    /// no other: for this run's own, which no store trusts. It pins rather than accepting any
    /// certificate, so a client given it validates against the stack's own certificate (CA5359; #589-Q5).
    /// </summary>
    public static System.Net.Security.RemoteCertificateValidationCallback PinnedTo(string spki) =>
        (_, certificate, _, _) => certificate is X509Certificate2 presented && ForeignSites.SpkiOf(presented) == spki;

    /// <summary>A certificate for <c>*.{domain}</c>, made for this run and trusted by no one but the test context.</summary>
    internal static X509Certificate2 SelfSigned(string domain, params string[] alsoFor)
    {
        using RSA key = RSA.Create(2048);
        CertificateRequest request = new($"CN=*.{domain}", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        SubjectAlternativeNameBuilder names = new();
        names.AddDnsName("*." + domain);
        foreach (string name in alsoFor)
        {
            names.AddDnsName(name);
        }
        request.CertificateExtensions.Add(names.Build());
        using X509Certificate2 ephemeral = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddDays(1));

        // An ephemeral key is not usable by SslStream on macOS; a PKCS#12 round trip gives it a persisted one.
        return X509CertificateLoader.LoadPkcs12(ephemeral.Export(X509ContentType.Pkcs12), password: null);
    }

    public async ValueTask DisposeAsync()
    {
        await app.DisposeAsync();
        transport.Dispose();
        raw?.Dispose();
    }
}

/// <summary>One request the browser made to the cell and the response it received, body included.</summary>
public sealed record Exchange(
    string Method,
    Uri Url,
    IReadOnlyDictionary<string, string> RequestHeaders,
    int Status,
    IReadOnlyList<KeyValuePair<string, string>> Headers,
    byte[] Body)
{
    /// <summary>A response header's values joined with ", ", or null.</summary>
    public string? Header(string name) =>
        Headers.Where(header => header.Key.Equals(name, StringComparison.OrdinalIgnoreCase)).Select(header => header.Value).ToArray() is { Length: > 0 } values
            ? string.Join(", ", values)
            : null;

    /// <summary>A request header as the browser sent it, or null.</summary>
    public string? Sent(string name) => RequestHeaders.TryGetValue(name, out string? value) ? value : null;

    public string BodyText => System.Text.Encoding.UTF8.GetString(Body);

    /// <summary>What an assertion over the exchanges prints for this one: the URL with no query (<see cref="Redacted"/>).</summary>
    public override string ToString() => $"{Method} {Redacted.Url(Url)} -> {Status}";
}
