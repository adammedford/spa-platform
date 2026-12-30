using System.Collections.Concurrent;
using System.Net;
using System.Text.Json.Nodes;
using System.Threading.Channels;
using Amazon.SimpleSystemsManagement;
using Amazon.SimpleSystemsManagement.Model;
using Gateway.TestHarness;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Platform.Registry;
using Platform.Testing;

namespace Gateway.IntegrationTests.Functional;

/// <summary>
/// F-52: Parameter Store failing on a live poll, and what a retired client secret still serves (#1764,
/// part of #1605; contracts/http-contract.md → "When a dependency is unavailable"; #1583). The gateway
/// reads its secrets through the real source over the harness's Parameter Store stub.
///
/// The clock is a <c>FakeTimeProvider</c> started at the real time: advancing it fires the read deadline
/// and ages a retired secret, and a sign-in on it still works. The deadline and the grace are written
/// here as literals, so a changed one fails.
/// </summary>
public sealed class SecretOutageTests
{
    private const string MessageCanary = "ssm-message-canary-77e2c4";
    private const string MessageKind = "the parameter store exception's message";
    private const string SecretSource = "Platform.Registry.ParameterStoreClientSecretSource";
    private const string RegistrySourceCategory = "Platform.Registry.RegistrySource";

    private static readonly TimeSpan SecretDeadline = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan Grace = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan Tick = TimeSpan.FromTicks(1);

    /// <summary>Real time: how long a step may take before the test calls it hung.</summary>
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    private static readonly RequestOptions Manual = new() { Redirect = RedirectMode.Manual };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// F-52, first half: a live poll whose candidate names a secret that fails, or that runs out its 10 s
    /// deadline, logs the secret's Warning and the poll's Error; <c>/readyz</c> stays 200 at the live
    /// revision and the live snapshot serves a session and a new login. Once the parameter reads, the
    /// next poll applies the revision.
    /// </summary>
    [Theory]
    [InlineData("failure", "InternalServerError")]
    [InlineData("deadline", "deadline_exceeded")]
    public async Task A_secret_that_fails_or_runs_out_its_deadline_on_a_live_poll_leaves_the_live_snapshot_serving(string fault, string reason)
    {
        FakeTimeProvider clock = TestClock.At(DateTimeOffset.UtcNow);
        await using GatewayHarness harness = await GatewayHarness.StartAsync(
            new GatewayHarnessOptions { Clock = clock, SecretsThroughParameterStore = true }, Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Ct);
        HarnessApp live = harness.App("app1");
        (string parameter, _) = GatewayHarness.SecretParameter(live.SecretRef);

        RefreshOutcome outcome;
        string candidateRef;
        if (fault == "failure")
        {
            harness.SecretParameters!.Fail(
                parameter, new AmazonSimpleSystemsManagementException(MessageCanary) { ErrorCode = "InternalServerError" });
            (_, HarnessApp after, outcome) = await harness.RotateClientAsync("app1", Ct);
            candidateRef = after.SecretRef;
        }
        else
        {
            ReadStall stall = harness.SecretParameters!.Stall(parameter);
            Task<(HarnessApp Before, HarnessApp After, RefreshOutcome Outcome)> poll = harness.RotateClientAsync("app1", Ct);
            CancellationToken read = await stall.Entered.WaitAsync(Patience, Ct);
            clock.Advance(SecretDeadline - Tick);
            Assert.False(read.IsCancellationRequested, "the secret's read was cut off before 10 s.");
            clock.Advance(Tick);
            Assert.True(read.IsCancellationRequested, "the secret's read was not cut off at 10 s.");
            (_, HarnessApp after, outcome) = await poll.WaitAsync(Patience, Ct);
            candidateRef = after.SecretRef;
        }

        Assert.Equal(RefreshOutcome.SecretsUnreadable, outcome);
        Assert.NotEqual(live.SecretRef, candidateRef);
        CapturedLine secret = Assert.Single(harness.Log.Lines, line => line.Category == SecretSource && line.Level >= LogLevel.Warning);
        Assert.Equal(LogLevel.Warning, secret.Level);
        Assert.Contains(new("SecretRef", candidateRef), secret.State);
        Assert.Contains(new("Reason", reason), secret.State);
        CapturedLine app = Assert.Single(
            harness.Log.Lines,
            line => line.Category == RegistrySourceCategory && line.Level == LogLevel.Warning && line.State.Any(pair => pair.Key == "SecretRef"));
        Assert.Contains(new("AppId", "app1"), app.State);
        Assert.Contains(new("SecretRef", candidateRef), app.State);
        CapturedLine error = Assert.Single(harness.Log.Lines, line => line.Category == RegistrySourceCategory && line.Level == LogLevel.Error);
        Assert.Contains(new("Candidate", 2L), error.State);
        Assert.Contains(new("Revision", 1L), error.State);

        // Ready at the live revision, and the live snapshot serves: the session's shell and API, and a new
        // login under the live client, whose code exchange authenticates with the secret already held.
        (HttpStatusCode status, long? revision, _) = await harness.Hosts[0].ReadyzAsync(Ct);
        Assert.Equal((HttpStatusCode.OK, 1L), (status, revision));
        Assert.Equal(FixtureFiles.Spa("app1")["index.html"], (await browser.NavigateAsync(live.Url("/"), ct: Ct)).Bytes);
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/api/orders/whoami", ct: Ct)).StatusCode);
        using (TestBrowser second = harness.CreateBrowser())
        {
            await harness.SignInAsync(second, live, Ct);
        }

        Assert.Equal(live.ClientId, harness.Idp.Grants[^1].ClientId);

        // The parameter reads again, and the revision that waited goes live.
        harness.SecretParameters!.Clear(parameter);
        Assert.Equal(RefreshOutcome.Swapped, await harness.RefreshRegistryAsync(Ct).WaitAsync(Patience, Ct));
        Assert.Equal(2, harness.Registry.Current.Revision);

        SweepVerdict verdict = harness.Sweep(LogReading.RenderedAndText, new Canary(MessageKind, MessageCanary));
        Assert.True(verdict.Failures.Count == 0, verdict.ToString());
        Assert.Equal(1, verdict.SearchedByKind.GetValueOrDefault(MessageKind));
    }

    /// <summary>
    /// F-52, second half: once a secret is rotated, or its app removed, and the registry swapped, a
    /// request host resolution pinned before the swap still builds its login from the outgoing secret
    /// inside 2 minutes, and cannot after 2 minutes and a poll. A rollback to the outgoing version, its
    /// parameter deleted meanwhile, is refused at once, while the retired copy is still answering: the
    /// preload reads Parameter Store and never passes from that copy.
    /// </summary>
    [Theory]
    [InlineData("rotation")]
    [InlineData("removal")]
    public async Task A_retired_secret_serves_in_flight_requests_for_two_minutes_and_a_rollback_to_its_deleted_version_fails_at_once(string departure)
    {
        FakeTimeProvider clock = TestClock.At(DateTimeOffset.UtcNow);
        PinnedRequests pinned = new();
        await using GatewayHarness harness = await GatewayHarness.StartAsync(
            new GatewayHarnessOptions { Clock = clock, SecretsThroughParameterStore = true, ConfigureServices = pinned.Install }, Ct);

        // Disposed before the harness, so a failed assertion does not leave its shutdown waiting on held requests.
        using PinnedRequests releasedFirst = pinned;
        HarnessApp outgoing = harness.App("app2");
        (string parameter, _) = GatewayHarness.SecretParameter(outgoing.SecretRef);
        JsonNode outgoingEntry = Entry(harness.RegistryDocument, "app2").DeepClone();
        using TestBrowser browser = harness.CreateBrowser();

        // Three logins, each past host resolution and short of the options that read the secret.
        PinnedRequests.Held inside = await pinned.HoldAsync(() => browser.NavigateAsync(outgoing.Url("/bff/login"), Manual, Ct));
        PinnedRequests.Held last = await pinned.HoldAsync(() => browser.NavigateAsync(outgoing.Url("/bff/login"), Manual, Ct));
        PinnedRequests.Held late = await pinned.HoldAsync(() => browser.NavigateAsync(outgoing.Url("/bff/login"), Manual, Ct));

        RefreshOutcome swapped = departure == "rotation"
            ? (await harness.RotateClientAsync("app2", Ct)).Outcome
            : await harness.UpdateRegistryAsync(next => next["apps"]!.AsArray().Remove(Entry(next, "app2")), Ct);
        Assert.Equal(RefreshOutcome.Swapped, swapped);
        Assert.Equal(2, harness.Registry.Current.Revision);

        // The rollback, with no time passed: the version is gone from Parameter Store, so the candidate is refused.
        await harness.SecretParameters!.DeleteParameterAsync(new DeleteParameterRequest { Name = parameter }, Ct);
        RefreshOutcome rollback = await harness.UpdateRegistryAsync(next =>
        {
            JsonArray entries = next["apps"]!.AsArray();
            if (departure == "rotation")
            {
                entries.Remove(Entry(next, "app2"));
            }

            entries.Add(outgoingEntry);
        }, Ct);
        Assert.Equal(RefreshOutcome.SecretsUnreadable, rollback);
        Assert.Equal(2, harness.Registry.Current.Revision);
        CapturedLine refused = Assert.Single(harness.Log.Lines, line => line.Category == SecretSource && line.Level >= LogLevel.Warning);
        Assert.Contains(new("SecretRef", outgoing.SecretRef), refused.State);
        Assert.Contains(new("Reason", "ParameterNotFound"), refused.State);

        // The retired copy was there all along: the pinned requests build their login from it, at once and
        // at the last tick of the 2 minutes, a poll between.
        AssertLoginOf(outgoing, await inside.ReleaseAsync());
        clock.Advance(Grace - Tick);
        await harness.RefreshRegistryAsync(Ct);
        AssertLoginOf(outgoing, await last.ReleaseAsync());

        clock.Advance(Tick);
        await harness.RefreshRegistryAsync(Ct);
        BrowserResponse expired = await late.ReleaseAsync();
        Assert.Equal(HttpStatusCode.InternalServerError, expired.StatusCode);
        Assert.Contains(harness.Log.Lines, line =>
            line.Exception is InvalidOperationException thrown
            && thrown.Message.Contains($"'{outgoing.SecretRef}' was not preloaded", StringComparison.Ordinal));
        Assert.Equal((HttpStatusCode.OK, 2L), Ready(await harness.Hosts[0].ReadyzAsync(Ct)));
    }

    /// <summary>The redirect to the provider that a login under <paramref name="app"/>'s own client sends.</summary>
    private static void AssertLoginOf(HarnessApp app, BrowserResponse response)
    {
        Assert.Equal(HttpStatusCode.Redirect, response.StatusCode);
        Assert.Equal(app.ClientId, QueryHelpers.ParseQuery(new Uri(response.Header("Location")!).Query)["client_id"].ToString());
    }

    private static JsonObject Entry(JsonObject document, string appId) =>
        document["apps"]!.AsArray().OfType<JsonObject>().Single(entry => entry["appId"]?.GetValue<string>() == appId);

    private static (HttpStatusCode, long?) Ready((HttpStatusCode Status, long? Revision, string? Instance) answer) =>
        (answer.Status, answer.Revision);

    /// <summary>
    /// Holds a request the composed gateway has pinned to its snapshot, before it reads that snapshot's
    /// secret. <c>UseAuthentication</c> asks <see cref="IAuthenticationHandlerProvider"/> for the app's
    /// OpenID Connect handler, whose options read the secret, after host resolution pinned the app
    /// (contracts/pipeline.md), so holding that call is a request in flight across the swap. The framework
    /// asks it for every request-handling scheme:
    /// https://github.com/dotnet/aspnetcore/blob/v10.0.0/src/Security/Authentication/Core/src/AuthenticationMiddleware.cs
    /// </summary>
    private sealed class PinnedRequests : IDisposable
    {
        private readonly Channel<TaskCompletionSource> arrived = Channel.CreateUnbounded<TaskCompletionSource>();
        private readonly ConcurrentQueue<TaskCompletionSource> gates = new();
        private int holds;

        /// <summary>Lets every request still held go on.</summary>
        public void Dispose()
        {
            foreach (TaskCompletionSource gate in gates)
            {
                gate.TrySetResult();
            }
        }

        public void Install(IServiceCollection services)
        {
            ServiceDescriptor inner = services.Single(d => d.ServiceType == typeof(IAuthenticationHandlerProvider));
            services.Remove(inner);
            services.AddScoped<IAuthenticationHandlerProvider>(provider => new HoldingHandlers(
                (IAuthenticationHandlerProvider)ActivatorUtilities.CreateInstance(provider, inner.ImplementationType!), this));
        }

        /// <summary>Sends one request and returns once the gateway is holding it.</summary>
        public async Task<Held> HoldAsync(Func<Task<BrowserResponse>> send)
        {
            Interlocked.Increment(ref holds);
            Task<BrowserResponse> response = send();
            return new Held(await arrived.Reader.ReadAsync(Ct).AsTask().WaitAsync(Patience, Ct), response);
        }

        private Task PassAsync()
        {
            if (Interlocked.Decrement(ref holds) < 0)
            {
                Interlocked.Increment(ref holds);
                return Task.CompletedTask;
            }

            TaskCompletionSource gate = new(TaskCreationOptions.RunContinuationsAsynchronously);
            gates.Enqueue(gate);
            Assert.True(arrived.Writer.TryWrite(gate));
            return gate.Task;
        }

        /// <summary>One request the gateway is holding.</summary>
        public sealed record Held(TaskCompletionSource Gate, Task<BrowserResponse> Response)
        {
            public Task<BrowserResponse> ReleaseAsync()
            {
                Gate.SetResult();
                return Response.WaitAsync(Patience, Ct);
            }
        }

        private sealed class HoldingHandlers(IAuthenticationHandlerProvider inner, PinnedRequests requests) : IAuthenticationHandlerProvider
        {
            public async Task<IAuthenticationHandler?> GetHandlerAsync(HttpContext context, string authenticationScheme)
            {
                await requests.PassAsync();
                return await inner.GetHandlerAsync(context, authenticationScheme);
            }
        }
    }
}
