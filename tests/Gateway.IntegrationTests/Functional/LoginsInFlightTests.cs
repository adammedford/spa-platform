using System.Net;
using Gateway.TestHarness;

namespace Gateway.IntegrationTests.Functional;

/// <summary>
/// The bound of ten logins in flight for one browser on one app's host (#1997), through the composed
/// gateway on Kestrel (#2009). <c>LoginStateBoundTests</c> in <c>Platform.Identity.Tests</c> proves which
/// login goes, on an <c>HttpContext</c> it builds itself; this proves that a real server accepts ten
/// logins' cookies on a request and delivers the ones that expire a login.
/// </summary>
public sealed class LoginsInFlightTests
{
    // contracts/http-contract.md -> Cookies, "Login state".
    private const string Correlation = "__Host-spa-corr.";
    private const string Nonce = "__Host-spa-nonce.";

    private static readonly RequestOptions Manual = new() { Redirect = RedirectMode.Manual };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Ten_unfinished_logins_are_accepted_and_an_eleventh_leaves_ten_and_finishes_with_a_session()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        HarnessApp app = harness.App("app1");
        using TestBrowser browser = harness.CreateBrowser();

        // A CookieContainer keeps 20 cookies per domain by default and drops the older ones past that.
        // Twenty is ten logins' cookies, so at the default the jar would hold the bound for the gateway.
        // https://learn.microsoft.com/dotnet/api/system.net.cookiecontainer.defaultperdomaincookielimit
        browser.Cookies.PerDomainCapacity = 100;

        for (int login = 0; login < 10; login++)
        {
            BrowserResponse challenge = await browser.NavigateAsync(app.Url("/"), Manual, Ct);
            Assert.Equal(HttpStatusCode.Redirect, challenge.StatusCode);
            Assert.Equal(harness.Idp.AuthorizeEndpoint, WithoutQuery(new Uri(challenge.Header("Location")!)));
        }

        Assert.Equal((10, 10), LoginsHeld(browser));

        // The gateway's own answer to a fetch with no session, on a request that carried all twenty: a
        // server that refused the size or the number of its headers would answer 431 or 400.
        BrowserResponse answered = await browser.GetAsync("/bff/session", ct: Ct);
        Assert.Equal(20, answered.Sent("Cookie")?.Split("; ").Length);
        Assert.Equal((HttpStatusCode)Contract.Error("unauthenticated").Status, answered.StatusCode);

        Uri callback = await harness.SignInUpToAsync(browser, app, SignInStop.Callback, ct: Ct);

        // Counts only: which login went follows the order of the Cookie header, which a CookieContainer
        // does not promise.
        Assert.Equal((10, 10), LoginsHeld(browser));

        BrowserResponse landed = await browser.NavigateAsync(callback, ct: Ct);
        Assert.Equal((HttpStatusCode.OK, app.Url("/").ToString()), (landed.StatusCode, WithoutQuery(landed.Url)));
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/bff/session", ct: Ct)).StatusCode);
    }

    /// <summary>A URL a failure may print: the query of a login's redirect holds its state, and a callback's the code too.</summary>
    private static string WithoutQuery(Uri url) => url.GetLeftPart(UriPartial.Path);

    /// <summary>How many correlation cookies and how many nonce cookies the browser holds.</summary>
    private static (int Correlation, int Nonce) LoginsHeld(TestBrowser browser) => (
        browser.AllCookies.Count(cookie => cookie.Name.StartsWith(Correlation, StringComparison.Ordinal)),
        browser.AllCookies.Count(cookie => cookie.Name.StartsWith(Nonce, StringComparison.Ordinal)));
}
