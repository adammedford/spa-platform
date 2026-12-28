using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text.Json.Nodes;
using Gateway.TestHarness;
using Microsoft.Extensions.Time.Testing;
using Platform.Proxy;
using Platform.Registry;
using Platform.Testing;

namespace Gateway.SecurityTests.Negative;

/// <summary>
/// N-33 to N-35, the composed upstream failure rows (<c>contracts/test-ids.md</c>; change request
/// #734; #715 Q9): an upstream that refuses the connection is 502 <c>upstream_unavailable</c>, one that
/// stays silent before its headers past the entry's <c>timeoutSeconds</c> is 504
/// <c>upstream_timeout</c>, and one call over the HTTP/1.1 connection bound of one app's API is 504
/// <c>upstream_timeout</c> with no upstream headers and never reaches the upstream
/// (<c>contracts/upstream-contract.md</c> -> Timeouts and failures). Workstream 4 proves the same three
/// in its own project, under no id; this is the composed gateway, from <c>Program.cs</c>, behind a
/// signed-in browser, because only a call that carries a session is ever forwarded.
///
/// <para>Each test lists its own <see cref="ControlledUpstream"/> under <see cref="ApiName"/>, with a
/// short <c>timeoutSeconds</c>, the way <see cref="UpstreamResponseTests"/> lists its hostile one;
/// <c>fixtures/</c> is not changed. None of the three is a refusal by a rule, so each asserts that its
/// request line carries no rule id. The arrangement follows Adam's Confirm of 2026-11-04 on #799, whose
/// Q12 to Q26 are this ticket's Q1 to Q15.</para>
/// </summary>
public sealed class UpstreamFailureTests
{
    /// <summary>The API name the controlled upstream is listed under, for these tests only.</summary>
    private const string ApiName = "controlled";

    /// <summary>The bound under test: the production constant, read rather than copied (#715 Q6, Q9).</summary>
    private const int N = ProxyLimits.MaxHttp11ConnectionsPerApi;

    /// <summary>N-34's idle limit: the schema's least.</summary>
    private const int SilentTimeoutSeconds = 1;

    /// <summary>N-35's idle limit: eight of the upstream's beats inside it, as workstream 4's proof has (#738 Q6).</summary>
    private const int BoundTimeoutSeconds = 2;

    /// <summary>The upstream path of the call over the bound, after the proxy removes <c>/api/controlled</c>.</summary>
    private const string Extra = "/extra";

    /// <summary>
    /// How long N-35 may take to start its hosts and sign in, so a hang in setup is a failure as much as
    /// one in the proof (Confirm Q16). It tells a hang from a slow start and measures nothing, so it is
    /// long: on a loaded machine a start has taken more than two minutes (#2038).
    /// </summary>
    private static readonly TimeSpan StartBudget = TimeSpan.FromMinutes(10);

    /// <summary>
    /// One deadline for N-35's proof, from its log baseline to its last assertion. It starts once the
    /// setup is done, so a slow start takes nothing from it (#2038).
    /// </summary>
    private static readonly TimeSpan Deadline = TimeSpan.FromSeconds(120);

    /// <summary>How long N-35 may take to reach its N held calls open at the upstream (Confirm Q16).</summary>
    private static readonly TimeSpan HeldBudget = TimeSpan.FromSeconds(30);

    /// <summary>How long N-33's refusal precondition may take: a refusal on loopback is immediate.</summary>
    private static readonly TimeSpan RefusalBudget = TimeSpan.FromSeconds(5);

    /// <summary>Clean-up's own budget, not linked to the test's token, so a failed test still drains what it started.</summary>
    private static readonly TimeSpan CleanUpBudget = TimeSpan.FromSeconds(30);

    /// <summary>
    /// The slack past the idle limit a 504 may take on a loaded runner. Paired with a lower edge, it
    /// shows the answer came from the timeout and not from a fast failure; it is not a strict bound
    /// (Confirm Q7 of #799, on workstream 4's same window).
    /// </summary>
    private static readonly TimeSpan Slack = TimeSpan.FromSeconds(5);

    [Fact]
    public async Task An_upstream_that_refuses_the_connection_is_502_upstream_unavailable()
    {
        await using ControlledUpstream upstream = await ControlledUpstream.StartAsync(UpstreamBehaviour.Refuse, Suite.Ct);

        // The precondition, in this run and before the gateway is asked: a 502 also answers an upstream
        // that sends its headers and falls silent, so the row proves a refusal only while the port
        // refuses. Anything else, an answer or a connect that hangs, fails the setup (Confirm Q14).
        await AssertRefusedAsync(upstream);

        await using GatewayHarness harness = await StartWith(upstream, timeoutSeconds: 30, Suite.Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Suite.Ct);
        int before = await Observed.SettledCountAsync(harness, Suite.Ct);

        BrowserResponse response = await browser.GetAsync($"/api/{ApiName}/thing", ct: Suite.Ct);

        AssertProblem("upstream_unavailable", response);
        Assert.Null(await Observed.RuleOfOneRequestAsync(harness, before, Suite.Ct));
    }

    [Fact]
    public async Task An_upstream_silent_before_its_headers_past_the_timeout_is_504_upstream_timeout()
    {
        await using ControlledUpstream upstream = await ControlledUpstream.StartAsync(UpstreamBehaviour.Silent, Suite.Ct);
        await using GatewayHarness harness = await StartWith(upstream, SilentTimeoutSeconds, Suite.Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Suite.Ct);
        int before = await Observed.SettledCountAsync(harness, Suite.Ct);

        Stopwatch waited = Stopwatch.StartNew();
        BrowserResponse response = await browser.GetAsync($"/api/{ApiName}/thing", ct: Suite.Ct);
        waited.Stop();

        AssertProblem("upstream_timeout", response);
        Assert.Null(await Observed.RuleOfOneRequestAsync(harness, before, Suite.Ct));

        // The call reached the upstream over HTTP/1.1 and the answer waited for the idle limit: a
        // refusal, or a gateway that answered without forwarding, would be quick and leave the
        // upstream's record empty (Confirm Q21).
        ControlledUpstream.Event seen = Assert.Single(upstream.Requests);
        Assert.Equal("/thing", seen.Path);
        Assert.Equal("HTTP/1.1", seen.Protocol);
        Assert.InRange(
            waited.Elapsed,
            TimeSpan.FromSeconds(SilentTimeoutSeconds) - TimeSpan.FromMilliseconds(100),
            TimeSpan.FromSeconds(SilentTimeoutSeconds) + Slack);
    }

    /// <summary>
    /// The staged proof of #715 Q7, as workstream 4's <c>ConnectionBoundTests</c> runs it: N identified
    /// calls held open on N connections by the upstream's body traffic, then one more, which waits for a
    /// connection that never frees and is answered as silence before the headers. A simultaneous N + 1
    /// burst would not show which call was the one left out.
    /// </summary>
    [Fact]
    public async Task One_call_over_the_connection_bound_is_504_upstream_timeout_before_headers_and_the_upstream_never_sees_it()
    {
        await using ControlledUpstream upstream = await ControlledUpstream.StartAsync(UpstreamBehaviour.Trickle, Suite.Ct);
        (SignedInCell started, CancellationTokenSource proof) = await SetUpThenArmAsync(
            starting => SignedInCell.StartAsync(upstream, BoundTimeoutSeconds, starting), StartBudget, Deadline, TimeProvider.System, Suite.Ct);
        await using SignedInCell cell = started;
        using CancellationTokenSource armed = proof;
        using CancellationTokenSource deadline = CancellationTokenSource.CreateLinkedTokenSource(Suite.Ct, armed.Token);
        CancellationToken ct = deadline.Token;
        GatewayHarness harness = cell.Harness;
        TestBrowser browser = cell.Browser;

        // The baseline after sign-in and before the held calls (Confirm Q20). Held calls write their
        // request lines when they end, so while they are held the extra call's is the one new line.
        int before = await Observed.SettledCountAsync(harness, ct);

        string[] heldPaths = [.. Enumerable.Range(0, N).Select(i => $"/held/{i}")];
        List<Task<BrowserResponse>> held = [];
        try
        {
            // The test browser reads each body whole, so these complete only once the upstream is
            // released; whether they are held is read from the upstream's side.
            held.AddRange(heldPaths.Select(path => browser.GetAsync($"/api/{ApiName}{path}", ct: ct)));
            using (CancellationTokenSource holding = CancellationTokenSource.CreateLinkedTokenSource(ct))
            {
                holding.CancelAfter(HeldBudget);
                try
                {
                    await upstream.WaitForHeldAsync(heldPaths, holding.Token);
                }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested)
                {
                    Assert.Fail($"The {N} held calls were not open at the upstream within {HeldBudget.TotalSeconds} s.\n" + upstream.Describe());
                }
            }

            AssertStillHeld(upstream, heldPaths);

            // The extra call races the upstream's record of it. A call the gateway let through would be
            // held and trickled like the others, and the test browser would wait on its body, so the
            // race is what makes "the upstream never sees it" fail by name rather than at the deadline.
            Stopwatch waited = Stopwatch.StartNew();
            Task<BrowserResponse> extraCall = browser.GetAsync($"/api/{ApiName}{Extra}", ct: ct);
            held.Add(extraCall);
            using CancellationTokenSource watching = CancellationTokenSource.CreateLinkedTokenSource(ct);
            Task arrived = upstream.WaitForPathAsync(Extra, watching.Token);
            Task first = await Task.WhenAny(extraCall, arrived);
            await watching.CancelAsync();
            Assert.True(first == extraCall, "The call over the bound reached the upstream.\n" + upstream.Describe());
            BrowserResponse extra = await extraCall;
            waited.Stop();

            Assert.True(
                extra.StatusCode == HttpStatusCode.GatewayTimeout,
                $"The call over the bound answered {(int)extra.StatusCode}.\n{upstream.Describe()}");
            AssertProblem("upstream_timeout", extra);
            Assert.Null(extra.Header(ControlledUpstream.MarkerHeader));
            Assert.InRange(
                waited.Elapsed,
                TimeSpan.FromSeconds(BoundTimeoutSeconds) - ControlledUpstream.Beat,
                TimeSpan.FromSeconds(BoundTimeoutSeconds) + Slack);

            // The one new line is the extra call's: its status is the answer's, and it carries no rule.
            Assert.Null(await Observed.RuleOfOneRequestAsync(harness, before, ct));
            Assert.Equal((long)HttpStatusCode.GatewayTimeout, Observed.Number(Observed.RequestLines(harness)[before], "status"));

            // The same calls are held now as before the extra was sent, and nothing closed in between,
            // read from the retained timeline (Confirm Q19). The peak is the bound and not one past it,
            // and the upstream saw the held calls only, each over HTTP/1.1, the protocol the bound bounds.
            AssertStillHeld(upstream, heldPaths);
            Assert.Equal(N, upstream.PeakConnections);
            AssertOnlyTheHeldCallsArrived(upstream, heldPaths);

            upstream.Release();
            BrowserResponse[] answers = await Task.WhenAll(held.Take(N));

            // Before the bodies are compared: the upstream records what it wrote after the write that
            // completes the answer, so an answer can be here before its record is (#2038).
            await upstream.HandlersFinished().WaitAsync(ct);
            Assert.False(upstream.AnyEndedEarly, upstream.Describe());
            for (int i = 0; i < N; i++)
            {
                Assert.Equal(HttpStatusCode.OK, answers[i].StatusCode);

                // The control on the extra call's missing marker: the gateway forwards the header, so its
                // absence there means the upstream wrote nothing of that answer.
                Assert.Equal("1", answers[i].Header(ControlledUpstream.MarkerHeader));

                // The exact bytes the upstream wrote to that call, so a cut or padded body fails (Confirm Q17).
                Assert.Equal(upstream.WrittenBody(heldPaths[i]), answers[i].Body);
                Assert.EndsWith(ControlledUpstream.EndOfBody, answers[i].Body, StringComparison.Ordinal);
            }

            AssertOnlyTheHeldCallsArrived(upstream, heldPaths);
        }
        finally
        {
            await CleanUpAsync(upstream, deadline, held);
        }
    }

    /// <summary>
    /// N-35's setup bound, against a start that blocks its thread and never looks at its token, as a hang
    /// in the gateway's own synchronous start would: it fails by name, and a start that finishes after
    /// that is disposed rather than left running (#2038).
    /// </summary>
    [Fact]
    public async Task A_setup_that_hangs_fails_by_name_and_is_disposed_if_it_ever_finishes()
    {
        FakeTimeProvider clock = TestClock.New();
        using ManualResetEventSlim hang = new();
        LateCell late = new();
        CancellationToken given = default;
        try
        {
            Task setUp = SetUpThenArmAsync(
                starting =>
                {
                    given = starting;
                    clock.Advance(StartBudget);
                    hang.Wait(CancellationToken.None);
                    return Task.FromResult(late);
                },
                StartBudget, Deadline, clock, Suite.Ct);

            // Bounded here, so a setup bound that is gone is a failure of this test and not a hang of it.
            Exception? failure = await Record.ExceptionAsync(() => setUp.WaitAsync(CleanUpBudget, Suite.Ct));

            Assert.Contains("The setup did not finish", Assert.IsType<Xunit.Sdk.FailException>(failure).Message, StringComparison.Ordinal);
            Assert.True(given.IsCancellationRequested, "the start was not told to stop");
        }
        finally
        {
            hang.Set();
        }

        await late.Disposed.WaitAsync(CleanUpBudget, Suite.Ct);
    }

    /// <summary>N-35's proof has its whole deadline however long the setup took, and no more than it (#2038).</summary>
    [Fact]
    public async Task A_slow_setup_takes_nothing_from_the_proofs_deadline()
    {
        FakeTimeProvider clock = TestClock.New();
        (LateCell _, CancellationTokenSource proof) = await SetUpThenArmAsync(
            _ =>
            {
                clock.Advance(Deadline * 2);
                return Task.FromResult(new LateCell());
            },
            StartBudget, Deadline, clock, Suite.Ct);
        using CancellationTokenSource armed = proof;

        clock.Advance(Deadline - TimeSpan.FromSeconds(1));
        Assert.False(armed.IsCancellationRequested, "the setup used up the proof's time");
        clock.Advance(TimeSpan.FromSeconds(1));
        Assert.True(armed.IsCancellationRequested, "the proof has no deadline");
    }

    /// <summary>
    /// The double's own direct control (Confirm Q13), with no gateway in the way: it answers with the
    /// marker and the body N-35 relies on, and keeps nothing of the headers it was sent. The call
    /// carries canary <c>Authorization</c> and <c>Cookie</c> values, and neither may appear in the
    /// record a failure message prints (N-16).
    /// </summary>
    [Fact]
    public async Task The_controlled_upstream_answers_with_its_marker_and_body_and_keeps_no_header()
    {
        await using ControlledUpstream upstream = await ControlledUpstream.StartAsync(UpstreamBehaviour.Trickle, Suite.Ct);
        string canary = "canary-" + Guid.NewGuid().ToString("N");
        using HttpClient client = new(new SocketsHttpHandler { UseProxy = false });
        using HttpRequestMessage request = new(HttpMethod.Get, upstream.Origin + "/direct");
        request.Headers.TryAddWithoutValidation("Authorization", "Bearer " + canary);
        request.Headers.TryAddWithoutValidation("Cookie", "session=" + canary);

        Task<HttpResponseMessage> sent = client.SendAsync(request, Suite.Ct);
        await upstream.WaitForHeldAsync(["/direct"], Suite.Ct);
        await Task.Delay(ControlledUpstream.Beat * 2, Suite.Ct);
        upstream.Release();
        using HttpResponseMessage response = await sent;
        string body = await response.Content.ReadAsStringAsync(Suite.Ct);
        await upstream.HandlersFinished().WaitAsync(Suite.Ct);

        // Over a boolean, so a failure names what leaked without printing the canary (#1724).
        Assert.False(upstream.Describe().Contains(canary, StringComparison.Ordinal), "the double's record carries the canary it was sent");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("1", Assert.Single(response.Headers.GetValues(ControlledUpstream.MarkerHeader)));
        Assert.True(response.Headers.TransferEncodingChunked);
        Assert.Matches($"^\\{ControlledUpstream.BeatByte}+{ControlledUpstream.EndOfBody}$", body);
        Assert.Equal(upstream.WrittenBody("/direct"), body);
        ControlledUpstream.Event seen = Assert.Single(upstream.Requests);
        Assert.Equal("/direct", seen.Path);
        Assert.Equal("HTTP/1.1", seen.Protocol);
        Assert.False(upstream.AnyEndedEarly, upstream.Describe());
    }

    /// <summary>
    /// A direct connect to the refusing double, bounded, must be refused: no answer and no hang. It runs
    /// inside N-33, so the precondition holds for the run that asserts the 502.
    /// </summary>
    private static async Task AssertRefusedAsync(ControlledUpstream upstream)
    {
        Uri origin = new(upstream.Origin);
        using TcpClient client = new();
        using CancellationTokenSource budget = CancellationTokenSource.CreateLinkedTokenSource(Suite.Ct);
        budget.CancelAfter(RefusalBudget);
        try
        {
            await client.ConnectAsync(IPAddress.Loopback, origin.Port, budget.Token);
        }
        catch (SocketException refused)
        {
            Assert.True(
                refused.SocketErrorCode == SocketError.ConnectionRefused,
                $"N-33's port {origin.Port} failed the connect with {refused.SocketErrorCode}, not a refusal.");
            return;
        }
        catch (OperationCanceledException) when (!Suite.Ct.IsCancellationRequested)
        {
            Assert.Fail($"N-33's port {origin.Port} neither accepted nor refused a connect within {RefusalBudget.TotalSeconds} s.");
        }

        Assert.Fail($"N-33's port {origin.Port} accepted a connection, so a 502 there would not be a refusal.");
    }

    private static void AssertProblem(string code, BrowserResponse response)
    {
        Contract.ErrorRow expected = Contract.Error(code);
        Assert.Equal(expected.Status, (int)response.StatusCode);
        Assert.Equal("application/problem+json", response.Header("Content-Type"));
        Assert.Contains($"\"code\":\"{expected.Code}\"", response.Body, StringComparison.Ordinal);
    }

    /// <summary>
    /// Every one of <paramref name="heldPaths"/> is held now, each on its own connection, that many
    /// connections are open, and no connection has closed and no call ended since the first was
    /// accepted. A final peak or count alone would not show this.
    /// </summary>
    private static void AssertStillHeld(ControlledUpstream upstream, string[] heldPaths)
    {
        IReadOnlyDictionary<string, string> now = upstream.Held;
        bool held = now.Count == heldPaths.Length
            && heldPaths.All(now.ContainsKey)
            && now.Values.Distinct(StringComparer.Ordinal).Count() == heldPaths.Length
            && upstream.OpenConnections == heldPaths.Length
            && !upstream.AnyClosed
            && !upstream.AnyEndedEarly;
        Assert.True(held, "The held calls are not all still held on their own connections.\n" + upstream.Describe());
    }

    private static void AssertOnlyTheHeldCallsArrived(ControlledUpstream upstream, string[] heldPaths)
    {
        IReadOnlyList<ControlledUpstream.Event> requests = upstream.Requests;
        Assert.DoesNotContain(requests, seen => seen.Path == Extra);
        Assert.Equal(heldPaths.Order(StringComparer.Ordinal), requests.Select(seen => seen.Path!).Order(StringComparer.Ordinal));
        Assert.All(requests, seen => Assert.Equal("HTTP/1.1", seen.Protocol));
    }

    /// <summary>
    /// Runs <paramref name="setUp"/> under <paramref name="startBudget"/>, then arms and returns the
    /// proof's deadline, which the caller disposes. The setup runs on its own task and is waited for, not
    /// only cancelled, because the gateway's host start takes no token (<c>GatewayHost.StartServer</c>).
    /// </summary>
    private static async Task<(T Cell, CancellationTokenSource Proof)> SetUpThenArmAsync<T>(
        Func<CancellationToken, Task<T>> setUp, TimeSpan startBudget, TimeSpan proofBudget, TimeProvider clock, CancellationToken ct)
        where T : IAsyncDisposable
    {
        using CancellationTokenSource budget = new(startBudget, clock);
        using CancellationTokenSource starting = CancellationTokenSource.CreateLinkedTokenSource(ct, budget.Token);
        CancellationToken token = starting.Token;
        Task<T> started = Task.Run(() => setUp(token), CancellationToken.None);
        try
        {
            T cell = await started.WaitAsync(token);
            return (cell, new CancellationTokenSource(proofBudget, clock));
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
            _ = DisposeIfItFinishesAsync(started);
            ct.ThrowIfCancellationRequested();
            Assert.Fail($"The setup did not finish within {startBudget.TotalSeconds} s: a host's start or the sign-in hung.");
            throw;
        }
    }

    /// <summary>Disposes what an abandoned setup produced, if it ever does; its own failure is not the one reported.</summary>
    private static async Task DisposeIfItFinishesAsync<T>(Task<T> abandoned)
        where T : IAsyncDisposable
    {
        _ = await Task.WhenAny(abandoned);
        if (abandoned.IsCompletedSuccessfully)
        {
            await (await abandoned).DisposeAsync();
        }
    }

    /// <summary>N-35's cell and the browser signed in to its app 1.</summary>
    private sealed record SignedInCell(GatewayHarness Harness, TestBrowser Browser) : IAsyncDisposable
    {
        public static async Task<SignedInCell> StartAsync(ControlledUpstream upstream, int timeoutSeconds, CancellationToken ct)
        {
            GatewayHarness harness = await StartWith(upstream, timeoutSeconds, ct);
            SignedInCell cell = new(harness, harness.CreateBrowser());
            try
            {
                await harness.SignInAsync(cell.Browser, "app1", ct);
                return cell;
            }
            catch
            {
                await cell.DisposeAsync();
                throw;
            }
        }

        public ValueTask DisposeAsync()
        {
            Browser.Dispose();
            return Harness.DisposeAsync();
        }
    }

    /// <summary>Stands in for a cell, and says when it was disposed.</summary>
    private sealed class LateCell : IAsyncDisposable
    {
        private readonly TaskCompletionSource disposed = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task Disposed => disposed.Task;

        public ValueTask DisposeAsync()
        {
            disposed.TrySetResult();
            return ValueTask.CompletedTask;
        }
    }

    /// <summary>
    /// Releases the upstream, cancels whatever is still being sent, and drains every started call and
    /// every upstream handler under <see cref="CleanUpBudget"/>. It throws nothing, so a test's own
    /// failure is the one reported.
    /// </summary>
    private static async Task CleanUpAsync(
        ControlledUpstream upstream, CancellationTokenSource deadline, List<Task<BrowserResponse>> held)
    {
        upstream.Release();
        await deadline.CancelAsync();
        _ = await Task.WhenAny(Task.WhenAll(held), Task.Delay(CleanUpBudget, CancellationToken.None));
        _ = await Task.WhenAny(upstream.HandlersFinished(), Task.Delay(CleanUpBudget, CancellationToken.None));
    }

    /// <summary>
    /// A cell whose app 1 lists <paramref name="upstream"/> under <see cref="ApiName"/> with
    /// <paramref name="timeoutSeconds"/>. <c>Policy:AllowedUpstreams</c> is read when the gateway starts,
    /// so the upstream comes first and the cell is configured around it; the API is then published as
    /// an operator's would be, and the validator refuses an upstream the policy does not name.
    /// </summary>
    private static async Task<GatewayHarness> StartWith(ControlledUpstream upstream, int timeoutSeconds, CancellationToken ct)
    {
        // With no echo API the harness lists two allowed upstreams, at indices 0 and 1, so this adds a third.
        GatewayHarnessOptions options = new()
        {
            EchoApi = null,
            Configuration = new Dictionary<string, string?>
            {
                ["Policy:AllowedUpstreams:2"] = upstream.Origin,
            },
        };

        GatewayHarness harness = await GatewayHarness.StartAsync(options, ct);
        try
        {
            RefreshOutcome outcome = await harness.UpdateRegistryAsync(
                document => document["apps"]!.AsArray()
                    .Single(app => app!["appId"]!.GetValue<string>() == "app1")!
                    .AsObject()["apis"]!.AsArray()
                    .Add(new JsonObject
                    {
                        ["name"] = ApiName,
                        ["upstream"] = upstream.Origin,
                        ["timeoutSeconds"] = timeoutSeconds,
                    }),
                ct);

            Assert.Equal(RefreshOutcome.Swapped, outcome);
            return harness;
        }
        catch
        {
            await harness.DisposeAsync();
            throw;
        }
    }
}
