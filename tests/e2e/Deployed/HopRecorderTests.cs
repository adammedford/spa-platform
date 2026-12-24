using System.Reflection;
using System.Text.Json;
using Gateway.E2ETests.Stack;
using Microsoft.Playwright;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// What a navigation's hops keep of its requests (<see cref="HopRecorder"/>, #1933), over stand-ins for Playwright's
/// request and response: the Fetch Metadata comes from the complete headers, which also hold the session cookie, and
/// of those nothing else is kept (N-16). No browser.
/// </summary>
public sealed class HopRecorderTests
{
    private const string Canary = "canary-7d1f0c5e-session";

    private static readonly TimeSpan ShortBound = TimeSpan.FromMilliseconds(200);

    /// <summary>Far past <see cref="ShortBound"/>: a read with no bound fails here rather than hanging the suite.</summary>
    private static readonly TimeSpan Hung = TimeSpan.FromSeconds(20);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Dictionary<string, string> Complete() => new(StringComparer.Ordinal)
    {
        ["cookie"] = $"__Host-session={Canary}",
        ["sec-fetch-site"] = "cross-site",
        ["sec-fetch-mode"] = "navigate",
        ["sec-fetch-dest"] = "document",
    };

    [Fact]
    public async Task A_hop_holds_the_fetch_metadata_of_the_requests_complete_headers()
    {
        // Mutation: reading Request.Headers in HopRecorder, as before #1933, leaves all three empty and fails this test.
        HopRecorder recorder = new("provider.example.test");
        recorder.Keep(PlaywrightStandIn.Response(302, "https://shell.example.test/bff/chain?c=x", () => Task.FromResult(Complete())));
        recorder.Keep(PlaywrightStandIn.Response(302, "https://provider.example.test/oauth2/authorize?state=x", () => Task.FromResult(new Dictionary<string, string>(StringComparer.Ordinal))));

        IReadOnlyList<Hop> hops = await recorder.HopsAsync(Ct);

        Assert.Equal(
            [new Hop(302, "/bff/chain", false, "cross-site", "navigate", "document"), new Hop(302, "/oauth2/authorize", true, null, null, null)],
            hops);
    }

    [Fact]
    public async Task The_cookie_among_the_complete_headers_is_in_no_hop_no_record_and_no_message()
    {
        // Mutation: keeping the cookie in any field of the hop (as Dest, say) fails the first assertion; HopRecorder
        // letting a failed read's exception through, whose text a runner prints, fails with the canary in it.
        HopRecorder recorder = new("provider.example.test", ShortBound);
        recorder.Keep(PlaywrightStandIn.Response(302, "https://shell.example.test/bff/chain?c=x", () => Task.FromResult(Complete())));
        recorder.Keep(PlaywrightStandIn.Response(302, "https://provider.example.test/oauth2/authorize?state=x", () => throw new PlaywrightException($"cookie: {Canary}")));
        recorder.Keep(PlaywrightStandIn.Response(302, "https://shell.example.test/signin-oidc/orders?code=x", () => Task.FromException<Dictionary<string, string>>(new InvalidOperationException($"cookie: {Canary}"))));

        Navigation navigation = new(await recorder.HopsAsync(Ct), "/", false);

        Assert.DoesNotContain(Canary, JsonSerializer.Serialize(navigation), StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, string.Join('\n', navigation.Hops), StringComparison.Ordinal);
        ChainRecord record = new([.. FragmentsObserver.Engines.Select(engine => new ChainRun($"{engine} 1.0", FragmentsNavigations.ChainSteps(navigation), true))]);
        Assert.Equal("cross-site", Assert.Single(record.Runs[0].Steps).Site);
        Assert.DoesNotContain(Canary, JsonSerializer.Serialize(record), StringComparison.Ordinal);
        RowResult result = FragmentsObserver.Chain(record, new FragmentsContext(2, [.. record.Runs.Select(run => run.UserAgent)], []));
        Assert.DoesNotContain(Canary, result.Message + string.Join('\n', result.Observations), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_request_whose_headers_cannot_be_read_leaves_its_values_empty_and_loses_no_hop()
    {
        // Mutation: dropping the bound from HopRecorder.HopsAsync waits for the third request for ever and fails at Hung;
        // awaiting the reads without catching their failure throws the first request's; blanking every hop once the
        // bound has passed loses the last hop's values.
        HopRecorder recorder = new("provider.example.test", ShortBound);
        recorder.Keep(PlaywrightStandIn.Response(302, "https://shell.example.test/a", () => throw new PlaywrightException("closed")));
        recorder.Keep(PlaywrightStandIn.Response(302, "https://shell.example.test/b", () => Task.FromException<Dictionary<string, string>>(new System.TimeoutException("late"))));
        recorder.Keep(PlaywrightStandIn.Response(302, "https://shell.example.test/c", () => new TaskCompletionSource<Dictionary<string, string>>().Task));
        recorder.Keep(PlaywrightStandIn.Response(200, "https://shell.example.test/d", () => Task.FromResult(Complete())));

        IReadOnlyList<Hop> hops = await recorder.HopsAsync(Ct).WaitAsync(Hung, Ct);

        Assert.Equal(
            [
                new Hop(302, "/a", false, null, null, null),
                new Hop(302, "/b", false, null, null, null),
                new Hop(302, "/c", false, null, null, null),
                new Hop(200, "/d", false, "cross-site", "navigate", "document"),
            ],
            hops);
    }
}

/// <summary>
/// A stand-in for the few members of Playwright's <see cref="IResponse"/> and <see cref="IRequest"/> a hop is read from;
/// any other throws. <see cref="IRequest.Headers"/> holds no <c>Sec-Fetch-*</c>, as Chromium's did on the cell (#1011 row 9).
/// </summary>
public class PlaywrightStandIn : DispatchProxy
{
    private Dictionary<string, Func<object>> answers = [];

    public static IResponse Response(int status, string url, Func<Task<Dictionary<string, string>>> allHeaders)
    {
        IRequest request = Answering<IRequest>(new(StringComparer.Ordinal)
        {
            ["get_" + nameof(IRequest.Headers)] = () => new Dictionary<string, string>(StringComparer.Ordinal) { ["accept"] = "text/html" },
            [nameof(IRequest.AllHeadersAsync)] = allHeaders,
        });
        return Answering<IResponse>(new(StringComparer.Ordinal)
        {
            ["get_" + nameof(IResponse.Status)] = () => status,
            ["get_" + nameof(IResponse.Url)] = () => url,
            ["get_" + nameof(IResponse.Request)] = () => request,
        });
    }

    private static T Answering<T>(Dictionary<string, Func<object>> answers)
        where T : class
    {
        T proxy = Create<T, PlaywrightStandIn>();
        ((PlaywrightStandIn)(object)proxy).answers = answers;
        return proxy;
    }

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
        answers.TryGetValue(targetMethod!.Name, out Func<object>? answer) ? answer() : throw new NotSupportedException($"a hop reads no {targetMethod.Name}.");
}
