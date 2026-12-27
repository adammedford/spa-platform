using System.Collections.Immutable;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using MockApi;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Amazon.SimpleSystemsManagement;
using Platform.Abstractions;
using Platform.Hosting;
using Platform.Registry;
using Platform.Testing;
using TestIdp;

namespace Gateway.TestHarness;

/// <summary>
/// The hermetic cell (task 6.1): the real gateway composition, and everything it talks to, in one test
/// process.
///
/// <list type="bullet">
/// <item>The gateway, started from its own <c>Program.cs</c> on Kestrel (<see cref="GatewayFactory"/>),
/// with the issuer in its configuration pointing at the test identity provider.</item>
/// <item>The real registry source and poller over an <see cref="InMemoryObjectStore"/>, which also holds
/// every release, as the cell's one bucket does. Client secrets come from a
/// <see cref="FakeClientSecretSource"/> holding the same secrets the provider's clients were registered
/// with.</item>
/// <item>The test identity provider (task 5.4) on a loopback port, with one client per app.</item>
/// <item>The real mock API (task 5.3) on two loopback listeners, <c>orders</c> and <c>reports</c>,
/// validating tokens against the test provider and admitting app 1's client and app 2's client
/// respectively, as in the cell. Who else it admits:
/// <see cref="GatewayHarnessOptions.ConfiguredMockApiAdmission"/>.</item>
/// <item>An echo upstream on a loopback listener, listed in every app as <see cref="GatewayHarnessOptions.EchoApi"/>.</item>
/// </list>
///
/// A test talks to it with <see cref="CreateBrowser"/>, or with <see cref="RawHttp"/> against
/// <see cref="GatewayAddress"/> for a request no browser sends. The registry is changed while the
/// gateway runs with <see cref="UpdateRegistryAsync"/>, which writes the object and then polls once, so
/// a test never waits out the poll interval.
///
/// <para>The gateway requires a session before it serves an asset or forwards an API call, as ADR-0008
/// decides, because the composition that ships does: <c>AddPlatformIdentity</c> binds the token source
/// the proxy's token step asks, and <c>UsePlatformShellGate</c> is always in the pipeline. The harness
/// adds nothing to either and has no switch to serve without a session, so a test signs a browser in
/// with <see cref="SignInAsync"/>, and a row about a request without a session asserts the refusal that
/// request gets (task 6.3c).</para>
///
/// <para>One host by default, as every Phase 1 suite runs. <see cref="GatewayHarnessOptions.TwoHosts"/>
/// starts two (plan row P2-5, #345): the real key ring over one Parameter Store stub, one session store,
/// one lease table and a deterministic instance id each, behind a balancer that alternates between them.
/// Every registry write polls the first host only, so a test leaves the others behind until it polls
/// them itself (<see cref="GatewayHost.RefreshRegistryAsync"/>).</para>
/// </summary>
public sealed class GatewayHarness : IAsyncDisposable
{
    /// <summary>The registry object's key, as contracts/s3-layout.md fixes it.</summary>
    public const string RegistryKey = "registry/registry.json";

    /// <summary>
    /// The background poll interval. Long on purpose: the harness polls itself after every write, and a
    /// poll in the background would make the order of a test's log lines depend on timing.
    /// </summary>
    public const int PollSeconds = 3600;

    private readonly List<GatewayHost> hosts = [];
    private readonly EchoUpstreamListener echoListener;
    private readonly Dictionary<string, HarnessApp> apps = new(StringComparer.Ordinal);
    private readonly SemaphoreSlim registryWrites = new(1, 1);
    private JsonObject document;

    // Whether the registry object is in the bucket. Under GatewayHarnessOptions.RegistryAtStart false it
    // is not until the first publish, and reading it to learn its ETag would be refused in the refusal
    // mode rather than answered null.
    private bool registryWritten;

    private GatewayHarness(
        GatewayHarnessOptions options,
        TestIdentityProvider idp,
        MockApiHost mockApi,
        EchoUpstream echo,
        EchoUpstreamListener echoListener,
        InMemoryObjectStore store,
        SwitchableObjectStore gatewayStore,
        FakeClientSecretSource secrets,
        CapturedLog log,
        JsonObject document)
    {
        Options = options;
        Idp = idp;
        MockApi = mockApi;
        Echo = echo;
        this.echoListener = echoListener;
        Store = store;
        GatewayStore = gatewayStore;
        Secrets = secrets;
        Log = log;
        this.document = document;
        SweepSource = new HarnessSource(this, options.Apps);
    }

    /// <summary>
    /// What the never-logged sweep reads of this harness (N-16; #1696): its lines, the client secrets it
    /// minted and the tokens its provider issued; a snapshot once it is disposed.
    /// </summary>
    internal HarnessSource SweepSource { get; }

    /// <summary>
    /// The never-logged search over this harness's own log (N-16; #1696): every value the harness
    /// recorded, with <paramref name="sent"/>, the values the test itself sent, each under a kind of its
    /// own, against every line in the form <paramref name="reading"/> names. Returns the verdict and
    /// never asserts; its failure text names a leak's kind, form and offset, never the value or the line.
    ///
    /// <para>A search made mid-test reads the log as it stands, so it can miss a line written after it,
    /// such as the request line <c>UsePlatformTelemetry</c> writes once the response has left (#1696
    /// Q11). The run-wide rendered sweep of <see cref="RunSweep.Default"/> is the backstop for those.
    /// <see cref="LogReading.RenderedAndText"/> throws once the harness is disposed: its record text is
    /// not kept (#1696 Q8).</para>
    /// </summary>
    public SweepVerdict Sweep(LogReading reading, params Canary[] sent)
    {
        ArgumentNullException.ThrowIfNull(sent);
        return RunSweep.Search([SweepSource], sent, reading);
    }

    /// <summary>Builds the next host's factory over the harness's shared parts; set once in <see cref="StartAsync"/>.</summary>
    private Func<int, (GatewayFactory Factory, string? Instance, ParameterStoreStub? Store, HostSessionStore? Sessions)> newHost = null!;

    private int nextTarget = -1;

    public GatewayHarnessOptions Options { get; }

    /// <summary>The test identity provider. Its fault switches are live.</summary>
    public TestIdentityProvider Idp { get; }

    /// <summary>The mock API. <c>AdmissionOf("orders").Admit(clientId)</c> is how F-07 admits app 3.</summary>
    public MockApiHost MockApi { get; }

    /// <summary>The echo upstream's recorder: every request that reached it.</summary>
    public EchoUpstream Echo { get; }

    /// <summary>Where the echo upstream listens.</summary>
    public Uri EchoAddress => echoListener.BaseAddress;

    /// <summary>
    /// The cell's bucket: the registry object and every release. It answers a key it does not hold as
    /// <see cref="GatewayHarnessOptions.MissingKeys"/> says.
    /// </summary>
    public InMemoryObjectStore Store { get; }

    /// <summary>
    /// The bucket as every gateway host reads it: <see cref="Store"/>, with a switch that refuses reads of
    /// a key it holds, as a role denied that key is refused (#429). The harness's own reads and writes go
    /// to <see cref="Store"/>, as <c>spactl</c>'s go to the bucket under another role.
    /// </summary>
    public SwitchableObjectStore GatewayStore { get; }

    /// <summary>The client secrets the gateway reads. Set a new reference here before publishing it (F-09).</summary>
    public FakeClientSecretSource Secrets { get; }

    /// <summary>
    /// The cell's Parameter Store for client secrets, every host's, under
    /// <see cref="GatewayHarnessOptions.SecretsThroughParameterStore"/>; null otherwise (#1516).
    /// </summary>
    public ParameterStoreStub? SecretParameters { get; private set; }

    /// <summary>
    /// The parameter name and version a <c>ssm:{name}:{version}</c> reference pins, split at its last
    /// colon as <c>contracts/registry.schema.json</c> (<c>clientSecretRef</c>) shapes it.
    /// </summary>
    public static (string Name, long Version) SecretParameter(string secretRef)
    {
        ArgumentNullException.ThrowIfNull(secretRef);
        const string Prefix = "ssm:";
        int colon = secretRef.LastIndexOf(':');
        return secretRef.StartsWith(Prefix, StringComparison.Ordinal) && colon > Prefix.Length
            ? (secretRef[Prefix.Length..colon], long.Parse(secretRef[(colon + 1)..], NumberStyles.None, CultureInfo.InvariantCulture))
            : throw new ArgumentException($"{secretRef} is not an ssm:{{name}}:{{version}} reference.", nameof(secretRef));
    }

    /// <summary>
    /// Puts a secret the harness minted where the gateway reads it: <see cref="Secrets"/>, and under
    /// <see cref="GatewayHarnessOptions.SecretsThroughParameterStore"/> also <see cref="SecretParameters"/>
    /// at the version the reference pins, failing loudly when the store would number it otherwise. Records
    /// the secret for the never-logged sweep under <paramref name="kind"/>, which its caller passes.
    /// </summary>
    private void SetSecret(string secretRef, string value, string kind)
    {
        // Recorded here, as it is minted, and never rebuilt from Apps at the end of the run: a rotation
        // replaces the app there, and the rotated-out secret must stay on the list (#1696 user story 3).
        SweepSource.Record(kind, value);
        Secrets[secretRef] = value;
        if (SecretParameters is { } store)
        {
            (string name, long version) = SecretParameter(secretRef);
            long written = store.Put(name, value);
            if (written != version)
            {
                throw new InvalidOperationException($"{secretRef} pins version {version}, but the store wrote version {written}.");
            }
        }
    }

    /// <summary>Every line any gateway host logged, as its formatter wrote it.</summary>
    public CapturedLog Log { get; }

    /// <summary>
    /// The gateway hosts, in the order they started (#345). The first is the one every single-host member
    /// below names, and the only one <see cref="UpdateRegistryAsync"/> and its siblings poll.
    /// </summary>
    public IReadOnlyList<GatewayHost> Hosts => hosts;

    /// <summary>The cell's one session store, every host's, or null under <see cref="KeyRingSharing.FrameworkDefault"/>.</summary>
    public SwitchableSessionStore? SessionStore { get; private set; }

    /// <summary>
    /// The cell's one refresh-lease table, every host's, or null under <see cref="KeyRingSharing.FrameworkDefault"/>
    /// and under <see cref="GatewayHarnessOptions.RefreshLeasesPerHost"/>.
    /// </summary>
    public RecordingRefreshLeases? RefreshLeases { get; private set; }

    /// <summary>The first gateway host's services.</summary>
    public IServiceProvider Services => hosts[0].Services;

    /// <summary>The first gateway host's own listener, e.g. <c>http://127.0.0.1:54321/</c>, for <see cref="RawHttp"/>.</summary>
    public Uri GatewayAddress => hosts[0].Address;

    /// <summary>The first gateway host's live registry, as its host resolution reads it.</summary>
    public IRegistry Registry => Services.GetRequiredService<IRegistry>();

    /// <summary>Every app the harness has registered with the provider, by appId, whether or not it is in the registry now.</summary>
    public IReadOnlyDictionary<string, HarnessApp> Apps => apps;

    /// <summary>A copy of the registry document last written.</summary>
    public JsonObject RegistryDocument => (JsonObject)document.DeepClone();

    /// <summary>The app with this appId.</summary>
    public HarnessApp App(string appId) =>
        apps.TryGetValue(appId, out HarnessApp? app) ? app : throw new KeyNotFoundException($"the harness has no app {appId}.");

    public static async Task<GatewayHarness> StartAsync(GatewayHarnessOptions? options = null, CancellationToken ct = default)
    {
        options ??= new GatewayHarnessOptions();

        TestIdentityProvider idp = new(options.IdpClock ?? options.Clock);
        idp.EndSessionStyle = options.Profile == "cognito" ? EndSessionStyle.Cognito : EndSessionStyle.Standard;
        await idp.StartAsync(ct);

        // The two listeners the plan fixes, on ports the system picks so suites can run side by side.
        MockApiOptions fixedPair = options.ConfiguredMockApiAdmission
            ? MockApiOptions.FromConfiguration(new ConfigurationBuilder().AddInMemoryCollection(MockApiConfiguration(idp.Issuer, options)).Build())
            : MockApiOptions.Default(idp.Issuer, idp.DiscoveryUri, ClientIdFor("app1"), ClientIdFor("app2"));
        MockApiHost mockApi = await MockApiHost.StartAsync(
            fixedPair with { Listeners = [.. fixedPair.Listeners.Select(listener => listener with { Port = 0 })] }, ct);

        EchoUpstream echo = new();
        EchoUpstreamListener echoListener = await echo.ListenAsync(ct);

        InMemoryObjectStore store = new(options.MissingKeys);
        SwitchableObjectStore gatewayStore = new(store);
        FakeClientSecretSource secrets = new();
        CapturedLog log = new();

        Dictionary<string, string> upstreams = MockApiListeners.ToDictionary(
            name => name, name => FetchMetadata.Origin(mockApi.BaseAddressOf(name)), StringComparer.Ordinal);
        if (options.EchoApi is { } echoApi)
        {
            upstreams[echoApi] = FetchMetadata.Origin(echoListener.BaseAddress);
        }

        Dictionary<string, string?> settings = new(StringComparer.OrdinalIgnoreCase)
        {
            ["Platform:Cell"] = "harness",
            ["Registry:Bucket"] = "harness-bucket",
            ["Registry:Key"] = RegistryKey,
            ["Registry:PollSeconds"] = PollSeconds.ToString(CultureInfo.InvariantCulture),
            ["Assets:Bucket"] = "harness-bucket",
            [$"Issuers:{options.IssuerName}:Authority"] = idp.BaseUrl,
            [$"Issuers:{options.IssuerName}:Profile"] = options.Profile,
            [$"Issuers:{options.IssuerName}:BrowserOrigin"] = idp.BaseUrl,
            ["Policy:AllowedHostSuffixes:0"] = TestApps.HostSuffix + ":8443",
            ["Session:Store"] = "memory",
            ["Session:MaxSessions"] = "10000",
        };
        int index = 0;
        foreach (string upstream in upstreams.Values.Distinct(StringComparer.Ordinal))
        {
            settings[$"Policy:AllowedUpstreams:{index++}"] = upstream;
        }

        for (int i = 0; i < options.TrustedNetworks.Count; i++)
        {
            settings[$"ForwardedHeaders:TrustedNetworks:{i}"] = options.TrustedNetworks[i];
        }

        foreach ((string key, string? value) in options.Configuration)
        {
            settings[key] = value;
        }

        bool cell = options.KeyRing != KeyRingSharing.FrameworkDefault;
        if (options.Hosts < 1 || (options.Hosts > 1 && !cell))
        {
            throw new ArgumentException(
                "a harness has at least one host, and more than one only over a key ring it sets (GatewayHarnessOptions.KeyRing).",
                nameof(options));
        }

        if (cell)
        {
            // The real ring's section (plan row P2-2): the prefix only, so the package uses the account's
            // default key, which the stub never checks.
            settings["DataProtection:ParameterPrefix"] = "/spa-platform/harness/data-protection/";
        }

        SwitchableSessionStore? sessionStore = cell ? new SwitchableSessionStore() : null;
        RecordingRefreshLeases? leases = cell && !options.RefreshLeasesPerHost ? new RecordingRefreshLeases(options.Clock ?? TimeProvider.System) : null;
        ParameterStoreStub? sharedParameterStore = options.KeyRing == KeyRingSharing.OneParameterStore ? new ParameterStoreStub() : null;
        ParameterStoreStub? secretParameters = options.SecretsThroughParameterStore ? new ParameterStoreStub() : null;

        // The harness's record (#1696), set once the harness exists and before any host starts: every
        // recorder below writes to it.
        HarnessSource recorder = null!;
        ISessionStore? recordedCellStore = null;

        (GatewayFactory, string?, ParameterStoreStub?, HostSessionStore?) NewHost(int index)
        {
            string? instance = cell ? options.InstanceIds[index] : null;
            ParameterStoreStub? parameterStore = options.KeyRing switch
            {
                KeyRingSharing.OneParameterStore => sharedParameterStore,
                KeyRingSharing.ParameterStorePerHost => new ParameterStoreStub(),
                _ => null,
            };

            // In cell mode the recorder sits over the switchable store the harness already holds, one for
            // every host, so each host's view still names that store as the shared one (#1696 Q2).
            HostSessionStore? sessions = instance is null ? null : new HostSessionStore(sessionStore!, recordedCellStore!);
            GatewayFactory hostFactory = new(settings, services => ConfigureHost(services, instance, parameterStore, sessions));
            return (hostFactory, instance, parameterStore, sessions);
        }

        void ConfigureHost(IServiceCollection services, string? instance, ParameterStoreStub? parameterStore, HostSessionStore? sessions)
        {
            if (parameterStore is not null)
            {
                StubUnderTheRing(services, parameterStore);
            }

            // The harness runs every registry poll itself (RefreshRegistryAsync). With more than one host a
            // background poll is the one thing that could move a host the test left behind: the poller's
            // first read is not awaited by the start (RegistryPoller.ExecuteAsync yields first), so on a
            // loaded machine it can land after the harness's next write. Seen in the check run of #345.
            if (cell)
            {
                foreach (ServiceDescriptor poller in services
                    .Where(d => d.ServiceType == typeof(Microsoft.Extensions.Hosting.IHostedService) && d.ImplementationType == typeof(RegistryPoller))
                    .ToList())
                {
                    services.Remove(poller);
                }
            }

            services.RemoveAll<IObjectStore>();
            services.AddSingleton<IObjectStore>(gatewayStore);
            services.RemoveAll<IClientSecretSource>();
            if (secretParameters is not null)
            {
                // One real source per host, each with its own cache, over the cell's one store (#1516).
                // On the host's clock, as AddPlatformRegistry builds it, so GatewayHarnessOptions.Clock drives
                // the read deadline and the retirement grace (#1764).
                services.AddSingleton<IClientSecretSource>(provider => new ParameterStoreClientSecretSource(
                    secretParameters,
                    provider.GetRequiredService<ILogger<ParameterStoreClientSecretSource>>(),
                    provider.GetRequiredService<TimeProvider>()));
            }
            else
            {
                // Every secret the gateway reads is recorded, whichever path put it in the table (#1696 Q1).
                services.AddSingleton<IClientSecretSource>(new RecordingClientSecretSource(secrets, recorder));
            }
            if (options.Clock is { } clock)
            {
                services.RemoveAll<TimeProvider>();
                services.AddSingleton(clock);
            }

            if (instance is not null)
            {
                // The cell's shared parts, replacing what the entry points registered with TryAdd: one
                // session store and one lease table for every host, as every task reads the one table
                // (plan rows P2-1 and P2-3), and the instance id /readyz names (change request P2-5,
                // decision 2: the harness injects a deterministic id through test services).
                services.RemoveAll<ISessionStore>();
                services.AddSingleton<ISessionStore>(sessions!);
                services.RemoveAll<IRefreshLeases>();
                services.AddSingleton<IRefreshLeases>(leases ?? new RecordingRefreshLeases(options.Clock ?? TimeProvider.System));
                services.RemoveAll<GatewayInstance>();
                services.AddSingleton(new GatewayInstance(instance));
            }

            options.ConfigureServices?.Invoke(services);

            if (instance is null)
            {
                RecordSessionStore(services, recorder);
            }

            // Beside the console logger, rendering with the formatter the gateway configured for it by
            // name. Last, as a stage host registers its capture, so a test's hook that clears the
            // providers cannot take the capture with them.
            services.AddSingleton<ILoggerProvider>(provider => log.ProviderFor(provider));
        }

        GatewayHarness harness = new(
            options, idp, mockApi, echo, echoListener, store, gatewayStore, secrets, log,
            new JsonObject { ["schemaVersion"] = 1, ["revision"] = 0, ["apps"] = new JsonArray() });
        harness.upstreamsByApi = upstreams;
        harness.settings = settings;
        harness.newHost = NewHost;
        harness.SessionStore = sessionStore;
        harness.RefreshLeases = leases;
        harness.SecretParameters = secretParameters;
        recorder = harness.SweepSource;
        if (sessionStore is not null)
        {
            recordedCellStore = new RecordingSessionStore(sessionStore, recorder, ownsInner: false);
        }

        // At each put, not at the gateway's read: a secret put and never read is recorded too (#1696 Q1).
        secretParameters?.Written = value => recorder.RecordUnlessKnown(CanaryKinds.TestSetClientSecret, value);

        try
        {
            // The first revision is in the bucket before the gateway starts, as it is when a task starts
            // in the cell: the poller's first read finds it.
            JsonArray entries = [];
            foreach (string appId in options.Apps)
            {
                HarnessApp app = harness.Register(appId, options.Fragments.GetValueOrDefault(appId) ?? []);
                await harness.PublishReleaseAsync(appId, options.Release, FixtureFiles.Spa(appId), ct);
                foreach (HarnessFragment fragment in app.Fragments)
                {
                    await harness.PublishFragmentReleaseAsync(
                        appId, fragment.FragmentId, options.Release, FixtureFiles.Fragment(appId, fragment.FragmentId), ct);
                }

                entries.Add(harness.EntryFor(app, options.Release));
            }

            // Without it, the document stays the revision-0 placeholder, so each host starts expecting the
            // empty snapshot the live registry holds before its first load, and the first publish writes
            // the object unconditionally.
            if (options.RegistryAtStart)
            {
                JsonObject first = new() { ["schemaVersion"] = 1, ["revision"] = 1, ["apps"] = entries };
                RaiseSchemaVersion(first);
                if (!await store.PutAsync(RegistryKey, Utf8(first.ToJsonString()), ifMatch: null, ct))
                {
                    throw new InvalidOperationException("the registry object already exists in a new store.");
                }

                harness.document = first;
                harness.registryWritten = true;
            }

            for (int i = 0; i < options.Hosts; i++)
            {
                await harness.StartHostCoreAsync(ct);
            }
        }
        catch
        {
            await harness.DisposeAsync();
            throw;
        }

        // Only a start that succeeded, and every one, so no test opts in to N-16's sweep (#1696 Q8).
        RunSweep.Default.Enrol(harness);
        return harness;
    }

    /// <summary>
    /// Starts one more gateway host over the same bucket, secrets, provider, session store, lease table
    /// and, under <see cref="KeyRingSharing.OneParameterStore"/>, the same ring: a replacement task
    /// starting in the cell (#332, F2). It reads the registry when it starts, as a task does, and is then
    /// polled only when a test says so.
    /// </summary>
    public Task<GatewayHost> StartHostAsync(CancellationToken ct = default) =>
        Options.KeyRing == KeyRingSharing.FrameworkDefault
            ? throw new InvalidOperationException(
                "a second host needs a key ring the harness sets (GatewayHarnessOptions.KeyRing); the framework's default ring is per machine.")
            : StartHostCoreAsync(ct);

    private async Task<GatewayHost> StartHostCoreAsync(CancellationToken ct)
    {
        if (hosts.Count >= Math.Max(1, Options.InstanceIds.Count) && Options.KeyRing != KeyRingSharing.FrameworkDefault)
        {
            throw new InvalidOperationException($"the harness has instance ids for {Options.InstanceIds.Count} hosts.");
        }

        (GatewayFactory factory, string? instance, ParameterStoreStub? parameterStore, HostSessionStore? sessions) = newHost(hosts.Count);
        GatewayHost host = new(instance, factory, parameterStore) { SessionStore = sessions };
        hosts.Add(host);
        host.StartServer();

        // In a one-host harness the poller's first read may still be in flight. One more poll waits for it
        // (the source runs one poll at a time) and settles the outcome either way. A cell-mode host has no
        // poller (ConfigureHost), so this is its first read of the registry, as a starting task's is.
        await host.RefreshRegistryAsync(ct);
        long expected = long.Parse(document["revision"]!.ToJsonString(), CultureInfo.InvariantCulture);
        if (host.Registry.Current.Revision != expected)
        {
            throw new InvalidOperationException(
                $"registry revision {expected} did not go live on {host}. The gateway log says why:" + Environment.NewLine
                + string.Join(Environment.NewLine, Log.Rendered.TakeLast(20)));
        }

        return host;
    }

    /// <summary>
    /// A browser whose network reaches the gateway through the stand-in load balancer. With one host every
    /// request goes to it; with more, the balancer alternates between them as the ALB spreads requests over
    /// its healthy targets.
    /// </summary>
    public TestBrowser CreateBrowser() => new(CreateLoadBalancer());

    /// <summary>
    /// A browser whose every request to a gateway name goes to the host <paramref name="route"/> names at
    /// the moment it is sent, so a test can start a login on one host and finish it on another (#345).
    /// </summary>
    public TestBrowser CreateBrowser(Func<GatewayHost> route)
    {
        ArgumentNullException.ThrowIfNull(route);
        return new(new LoadBalancerTransport(() => route().Address, DefaultClientAddress, SweepSource));
    }

    /// <summary>
    /// Puts the stub where a Parameter Store client registered before <c>Program.cs</c> would be: under the
    /// ring. <c>AddPlatformHosting</c> moves the client <c>AddPlatformRegistry</c> registered to a keyed
    /// registration of its own and puts its shield in the unkeyed place (<c>KeyRing.DecorateClient</c>,
    /// #216). A test service runs after <c>Program.cs</c> ("The test app's <c>builder.ConfigureServices</c>
    /// callback is executed after the app's <c>Program.cs</c> code is executed",
    /// https://learn.microsoft.com/aspnet/core/test/integration-tests#customize-webapplicationfactory),
    /// so a plain registration would be handed out bare, past the shield.
    /// Replacing the keyed registration keeps the shield over the stub, as in a cell. Fails loudly when the
    /// ring registered no keyed client, so a change to that shape is seen here rather than passing.
    /// </summary>
    private static void StubUnderTheRing(IServiceCollection services, ParameterStoreStub stub)
    {
        Type type = typeof(IAmazonSimpleSystemsManagement);
        ServiceDescriptor[] inner = [.. services.Where(d => d.ServiceType == type && d.IsKeyedService)];
        if (inner.Length != 1)
        {
            throw new InvalidOperationException(
                $"AddPlatformHosting registered {inner.Length} keyed Parameter Store clients for the key ring, not one; "
                + "the harness puts its stub under the ring there.");
        }

        services.Remove(inner[0]);
        services.Add(new ServiceDescriptor(type, inner[0].ServiceKey, stub));
    }

    /// <summary>
    /// Wraps the gateway's registered session store, the last registration, in the harness's recorder
    /// (#1696 Q2), on a start whose store the harness does not hold. The wrap is built from the
    /// registration as it stands, factory, type or instance, so the store is still the one the
    /// configuration chose (<c>Session:Store</c>, or a test's own). Fails loudly when there is none, so a
    /// change to how the gateway registers its store is seen here rather than leaving sessions unrecorded.
    /// </summary>
    private static void RecordSessionStore(IServiceCollection services, HarnessSource recorder)
    {
        ServiceDescriptor registered = services.LastOrDefault(d => d.ServiceType == typeof(ISessionStore) && !d.IsKeyedService)
            ?? throw new InvalidOperationException("the gateway registered no session store, so the harness has nothing to record.");
        services.RemoveAll<ISessionStore>();
        services.Add(new ServiceDescriptor(typeof(ISessionStore), provider => registered switch
        {
            { ImplementationInstance: ISessionStore instance } => new RecordingSessionStore(instance, recorder, ownsInner: false),
            { ImplementationFactory: { } factory } => new RecordingSessionStore((ISessionStore)factory(provider), recorder, ownsInner: true),
            _ => new RecordingSessionStore(
                (ISessionStore)ActivatorUtilities.CreateInstance(provider, registered.ImplementationType!), recorder, ownsInner: true),
        }, registered.Lifetime));
    }

    /// <summary>The stand-in load balancer on its own, alternating between the hosts in the order they started.</summary>
    /// <remarks>It records what each response carries for the never-logged sweep (#1696 Q15).</remarks>
    public LoadBalancerTransport CreateLoadBalancer() =>
        new(() => hosts[(int)((uint)Interlocked.Increment(ref nextTarget) % (uint)hosts.Count)].Address, DefaultClientAddress, SweepSource);

    /// <summary>The client address the transport's public constructors default to.</summary>
    private const string DefaultClientAddress = "198.51.100.7";

    /// <summary>
    /// Signs <paramref name="browser"/> in to an app the way a user does: a navigation to <c>/bff/login</c>,
    /// through the test provider (which approves at once, as <see cref="TestIdentityProvider.DefaultSubject"/>)
    /// and the app's callback, back to the shell. Returns the shell the browser landed on. Throws, naming
    /// where the login ended, when it did not land on the app's own origin with a 200.
    /// </summary>
    public Task<BrowserResponse> SignInAsync(TestBrowser browser, string appId, CancellationToken ct = default) =>
        SignInAsync(browser, App(appId), ct);

    /// <summary>
    /// As <see cref="SignInAsync(TestBrowser, string, CancellationToken)"/>, to an app the harness did not
    /// register: one a test onboarded by hand, as an adopter's tooling does, through <c>spactl</c> (#1516).
    /// </summary>
    public async Task<BrowserResponse> SignInAsync(TestBrowser browser, HarnessApp app, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(browser);
        ArgumentNullException.ThrowIfNull(app);
        BrowserResponse landed = await browser.NavigateAsync(app.Url("/bff/login"), ct: ct);
        if (landed.StatusCode != System.Net.HttpStatusCode.OK || !FetchMetadata.IsSameOrigin(app.Origin, landed.Url)
            || landed.RedirectedFrom.All(hop => hop.AbsolutePath != "/signin-oidc"))
        {
            throw new InvalidOperationException($"signing in to {app} ended at {landed}, not at the app's shell after its callback.");
        }

        return landed;
    }

    /// <summary>
    /// Signs <paramref name="browser"/> in to <paramref name="app"/> one hop at a time, each a typed
    /// navigation that follows no redirect, from <c>/bff/login</c> (with <paramref name="returnUrl"/> when
    /// given) up to <paramref name="stop"/>, and returns that hop's URL unrequested. The browser's page is
    /// the last hop requested. Throws, naming the stop, the hops and where the login ended by path and
    /// client id only, when a hop before the stop is not a redirect, the stop is not reached, or the stop's
    /// own check fails (#1702).
    /// </summary>
    public Task<Uri> SignInUpToAsync(TestBrowser browser, HarnessApp app, SignInStop stop,
                              string? returnUrl = null, CancellationToken ct = default) =>
        SignInDriver.SignInUpToAsync(this, browser, app, stop, returnUrl, ct);

    /// <summary>
    /// <see cref="SignInAsync(TestBrowser, HarnessApp, CancellationToken)"/> with every access token the
    /// provider issues meanwhile already expired, so the first call through an upstream route refreshes.
    /// The provider's access-token lifetime is put back to the value it had on entry, whether or not the
    /// sign-in lands (#1702).
    /// </summary>
    public Task<BrowserResponse> SignInWithExpiredAccessTokenAsync(TestBrowser browser, HarnessApp app,
                              CancellationToken ct = default) =>
        SignInDriver.SignInWithExpiredAccessTokenAsync(this, browser, app, ct);

    /// <summary>A browser signed in to every app of the first registry revision, in the order <see cref="GatewayHarnessOptions.Apps"/> lists them.</summary>
    public async Task<TestBrowser> CreateSignedInBrowserAsync(CancellationToken ct = default)
    {
        TestBrowser browser = CreateBrowser();
        try
        {
            foreach (string appId in Options.Apps)
            {
                await SignInAsync(browser, appId, ct);
            }
        }
        catch
        {
            browser.Dispose();
            throw;
        }

        return browser;
    }

    /// <summary>Polls the registry object once, as the poller would on its next tick.</summary>
    public Task<RefreshOutcome> RefreshRegistryAsync(CancellationToken ct = default) =>
        Services.GetRequiredService<RegistrySource>().RefreshAsync(ct);

    /// <summary>
    /// Copies the last document written, raises its revision by one, lets <paramref name="edit"/> change it,
    /// writes it and polls once. The outcome says whether it went live.
    /// </summary>
    public async Task<RefreshOutcome> UpdateRegistryAsync(Action<JsonObject> edit, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(edit);
        JsonObject next = RegistryDocument;
        next["revision"] = long.Parse(next["revision"]!.ToJsonString(), CultureInfo.InvariantCulture) + 1;
        edit(next);
        RaiseSchemaVersion(next);
        return await PublishRegistryAsync(next, ct);
    }

    /// <summary>
    /// <c>schemaVersion</c> as <c>spactl</c> writes it (#992, #993): 2 once any entry carries
    /// <c>fragments[]</c>, and never lowered, so a document no entry of which has ever carried a
    /// fragment stays at 1. <see cref="PublishRegistryAsync"/> writes a document as it stands, for a
    /// test that writes a version on purpose.
    /// </summary>
    private static void RaiseSchemaVersion(JsonObject next)
    {
        bool fragments = next["apps"] is JsonArray entries
            && entries.OfType<JsonObject>().Any(entry => entry["fragments"] is JsonArray { Count: > 0 });
        if (fragments)
        {
            next["schemaVersion"] = 2;
        }
    }

    /// <summary>
    /// Reads the registry object back into <see cref="RegistryDocument"/> after something other than the
    /// harness wrote it, as <c>spactl</c> run over <see cref="Store"/> does, and polls once, so the next
    /// <see cref="UpdateRegistryAsync"/> starts from what is in the bucket.
    /// </summary>
    public async Task<RefreshOutcome> ReloadRegistryDocumentAsync(CancellationToken ct = default)
    {
        StoredObject current = await Store.GetAsync(RegistryKey, ifNoneMatch: null, ct)
            ?? throw new InvalidOperationException("the registry object is missing.");
        await using (Stream body = current.Body!)
        {
            document = (await JsonNode.ParseAsync(body, cancellationToken: ct))!.AsObject();
        }

        registryWritten = true;
        return OutcomeOfWrite(await RefreshRegistryAsync(ct), current.ETag);
    }

    /// <summary>
    /// The platform configuration the gateway runs under, in the shape of
    /// contracts/platform-config.schema.json, for <c>spactl</c>'s <c>--config</c>: its <c>Policy</c> and
    /// <c>Issuers</c> sections bound a registry write as they bound the gateway's read.
    /// </summary>
    public JsonObject PlatformConfiguration()
    {
        JsonObject root = [];
        foreach ((string key, string? value) in settings.OrderBy(pair => pair.Key, StringComparer.Ordinal))
        {
            string[] path = key.Split(':');
            JsonNode parent = root;
            for (int i = 0; i < path.Length; i++)
            {
                bool last = i == path.Length - 1;
                bool nextIsIndex = !last && int.TryParse(path[i + 1], NumberStyles.None, CultureInfo.InvariantCulture, out _);
                // Configuration holds every value as text; the schema types its counts (PollSeconds,
                // MaxSessions) as integers, so a value that reads as one is written as one.
                JsonNode? child = !last ? (nextIsIndex ? new JsonArray() : new JsonObject())
                    : long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out long number) ? JsonValue.Create(number)
                    : JsonValue.Create(value);
                if (parent is JsonArray array)
                {
                    int at = int.Parse(path[i], CultureInfo.InvariantCulture);
                    while (array.Count <= at)
                    {
                        array.Add(null);
                    }

                    array[at] ??= child;
                    parent = array[at]!;
                }
                else
                {
                    JsonObject node = parent.AsObject();
                    if (!node.ContainsKey(path[i]))
                    {
                        node[path[i]] = child;
                    }

                    parent = node[path[i]]!;
                }
            }
        }

        return root;
    }

    private Dictionary<string, string?> settings = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// Writes <paramref name="next"/> as the registry object, as it stands, and polls once. The outcome is
    /// the write's: <see cref="RefreshOutcome.Swapped"/> when the written document is live and
    /// <see cref="RefreshOutcome.Rejected"/> when it was rejected, whichever poll read it first.
    /// </summary>
    public async Task<RefreshOutcome> PublishRegistryAsync(JsonObject next, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(next);
        RefreshOutcome outcome = await PublishRegistryTextAsync(next.ToJsonString(), ct);
        document = (JsonObject)next.DeepClone();
        return outcome;
    }

    /// <summary>
    /// Writes any text as the registry object, conditional on the version in the bucket as <c>spactl</c>
    /// writes it, and polls once. For a document that is not valid JSON, or not valid at all (F-09, N-14).
    /// <see cref="RegistryDocument"/> is not changed: the next <see cref="UpdateRegistryAsync"/> starts from
    /// the last document written as JSON.
    /// </summary>
    public async Task<RefreshOutcome> PublishRegistryTextAsync(string text, CancellationToken ct = default)
    {
        string written;
        await registryWrites.WaitAsync(ct);
        try
        {
            string? before = registryWritten ? await RegistryETagAsync(ct) : null;
            if (!await Store.PutAsync(RegistryKey, Utf8(text), before, ct))
            {
                throw new InvalidOperationException("the registry object changed under the harness.");
            }

            registryWritten = true;

            // Only the harness writes the object, and only under this lock, so this is the write's ETag.
            written = await RegistryETagAsync(ct);
        }
        finally
        {
            registryWrites.Release();
        }

        return OutcomeOfWrite(await RefreshRegistryAsync(ct), written);
    }

    /// <summary>
    /// The outcome of the write whose ETag is <paramref name="written"/>, from the outcome of the one poll
    /// the harness ran after it (task 6.1a). The gateway's own poller runs too, and its tick can land
    /// between the write and that poll: it swaps the document in, and the harness's conditional read then
    /// answers 304. So a poll that found the object unchanged reports <see cref="RefreshOutcome.Swapped"/>
    /// when the live snapshot was built from this write, and <see cref="RefreshOutcome.Rejected"/> when it
    /// was not: the source answers 304 only for the ETag it settled, and it settles an ETag that is not
    /// live only by rejecting it (<c>RegistrySource.RefreshOnceAsync</c>). Every other outcome is this
    /// poll's own, as it stands.
    /// </summary>
    private RefreshOutcome OutcomeOfWrite(RefreshOutcome polled, string written) =>
        polled != RefreshOutcome.NotModified ? polled
        : string.Equals(Registry.Current.ETag, written, StringComparison.Ordinal) ? RefreshOutcome.Swapped
        : RefreshOutcome.Rejected;

    private async Task<string> RegistryETagAsync(CancellationToken ct)
    {
        StoredObject current = await Store.GetAsync(RegistryKey, ifNoneMatch: null, ct)
            ?? throw new InvalidOperationException("the registry object is missing.");
        current.Body?.Dispose();
        return current.ETag;
    }

    /// <summary>
    /// Writes one release of a fragment into the bucket under
    /// <c>apps/{appId}/fragments/{fragmentId}/releases/{release}/</c>, the entry file last, as
    /// <c>fragment publish</c> writes it (#993), so a reader never finds an entry whose chunks are not
    /// there yet.
    /// </summary>
    public async Task PublishFragmentReleaseAsync(
        string appId, string fragmentId, string release, IReadOnlyDictionary<string, byte[]> files, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(files);
        string entry = FixtureFiles.AppDefinition(appId)["fragments"]?.AsArray().OfType<JsonObject>()
            .FirstOrDefault(fragment => fragment["fragmentId"]?.GetValue<string>() == fragmentId)?["entry"]?.GetValue<string>()
            ?? PlatformPaths.DefaultEntry;
        string prefix = $"apps/{appId}/fragments/{fragmentId}/releases/{release}/";
        foreach ((string path, byte[] bytes) in files.OrderBy(file => file.Key == entry ? 1 : 0))
        {
            if (!await Store.PutAsync(prefix + path, new MemoryStream(bytes), ifMatch: null, ct))
            {
                throw new InvalidOperationException($"{prefix}{path} already exists: a release is written once.");
            }
        }
    }

    /// <summary>Writes one release of an app into the bucket under <c>apps/{appId}/releases/{release}/</c>.</summary>
    public async Task PublishReleaseAsync(string appId, string release, IReadOnlyDictionary<string, byte[]> files, CancellationToken ct = default)
    {
        foreach ((string path, byte[] bytes) in files)
        {
            if (!await Store.PutAsync($"apps/{appId}/releases/{release}/{path}", new MemoryStream(bytes), ifMatch: null, ct))
            {
                throw new InvalidOperationException($"apps/{appId}/releases/{release}/{path} already exists: a release is written once.");
            }
        }
    }

    /// <summary>
    /// Onboards an app while the gateway runs, the hermetic half of F-07: a client at the provider, its
    /// secret where the gateway reads it, its release in the bucket and its entry in a new registry
    /// revision. The mock API does not admit its client: that is the API owner's decision, which the test
    /// takes with <c>MockApi.AdmissionOf(name).Admit(app.ClientId)</c>.
    /// </summary>
    public async Task<(HarnessApp App, RefreshOutcome Outcome)> OnboardAsync(string appId, CancellationToken ct = default)
    {
        HarnessApp app = apps.TryGetValue(appId, out HarnessApp? known) ? known : Register(appId);
        await PublishReleaseAsync(appId, Options.Release, FixtureFiles.Spa(appId), ct);
        RefreshOutcome outcome = await UpdateRegistryAsync(next => next["apps"]!.AsArray().Add(EntryFor(app, Options.Release)), ct);
        return (app, outcome);
    }

    /// <summary>
    /// Rotates an app onto a new client while the gateway runs (#332, F7 and F9): a new client at the
    /// provider with its own secret where the gateway reads it, and the app's entry naming it in a new
    /// registry revision. The old client stays registered at the provider, as it does until an operator
    /// deletes it, so what refuses a login under it is the gateway and not the provider's client list.
    /// <see cref="App"/> names the new client afterwards. Polls the first host only, like every write.
    /// </summary>
    public async Task<(HarnessApp Before, HarnessApp After, RefreshOutcome Outcome)> RotateClientAsync(string appId, CancellationToken ct = default)
    {
        HarnessApp before = App(appId);
        int rotation = rotations.TryGetValue(appId, out int done) ? done + 1 : 1;
        rotations[appId] = rotation;

        HarnessApp after = before with
        {
            ClientId = ClientIdFor(appId) + "-r" + rotation.ToString(CultureInfo.InvariantCulture),
            ClientSecret = "secret-" + appId + "-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16)),
            SecretRef = $"ssm:/spa-platform/harness/apps/{appId}/client-secret:{rotation + 1}",
        };
        Idp.AddClient(
            after.ClientId,
            after.ClientSecret,
            after.Url("/signin-oidc").ToString(),
            [after.Url("/signout-callback-oidc").ToString(), after.Url("/").ToString()]);
        SetSecret(after.SecretRef, after.ClientSecret, CanaryKinds.AppClientSecret);
        apps[appId] = after;

        RefreshOutcome outcome = await UpdateRegistryAsync(next =>
        {
            JsonArray entries = next["apps"]!.AsArray();
            int index = entries.Select((entry, i) => (entry, i))
                .Single(pair => pair.entry?["appId"]?.GetValue<string>() == appId).i;
            JsonObject rotated = EntryFor(after, entries[index]!["release"]!.GetValue<string>());
            KeepFragmentReleases(entries[index]!.AsObject(), rotated);
            entries[index] = rotated;
        }, ct);
        return (before, after, outcome);
    }

    private readonly Dictionary<string, int> rotations = new(StringComparer.Ordinal);

    /// <summary>
    /// Rotates one fragment of a shell onto a new client while the gateway runs: a new client at the
    /// provider with its own callback and secret, and the fragment's item naming it in a new registry
    /// revision, its release kept. The old client stays registered at the provider, as in
    /// <see cref="RotateClientAsync"/>. <see cref="HarnessApp.Fragment"/> names the new client afterwards.
    /// </summary>
    public async Task<(HarnessFragment Before, HarnessFragment After, RefreshOutcome Outcome)> RotateFragmentClientAsync(
        string appId, string fragmentId, CancellationToken ct = default)
    {
        HarnessApp app = App(appId);
        HarnessFragment before = app.Fragment(fragmentId);
        string key = appId + "/" + fragmentId;
        int rotation = rotations.TryGetValue(key, out int done) ? done + 1 : 1;
        rotations[key] = rotation;
        HarnessFragment after = before with
        {
            ClientId = ClientIdFor(appId, fragmentId) + "-r" + rotation.ToString(CultureInfo.InvariantCulture),
            ClientSecret = "secret-" + appId + "-" + fragmentId + "-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16)),
            SecretRef = $"ssm:/spa-platform/harness/apps/{appId}/fragments/{fragmentId}/client-secret:{rotation + 1}",
        };
        Idp.AddClient(
            after.ClientId,
            after.ClientSecret,
            app.Url("/signin-oidc/" + fragmentId).ToString(),
            [app.Url("/signout-callback-oidc").ToString(), app.Url("/").ToString()]);
        SetSecret(after.SecretRef, after.ClientSecret, CanaryKinds.FragmentClientSecret);
        apps[appId] = app with { Fragments = [.. app.Fragments.Select(f => f.FragmentId == fragmentId ? after : f)] };

        RefreshOutcome outcome = await UpdateRegistryAsync(next =>
        {
            JsonObject item = next["apps"]!.AsArray().OfType<JsonObject>()
                .Single(entry => entry["appId"]?.GetValue<string>() == appId)["fragments"]!.AsArray().OfType<JsonObject>()
                .Single(fragment => fragment["fragmentId"]?.GetValue<string>() == fragmentId);
            item["oauth"]!["clientId"] = after.ClientId;
            item["oauth"]!["clientSecretRef"] = after.SecretRef;
        }, ct);
        return (before, after, outcome);
    }

    /// <summary>
    /// The registry entry for an app: its fixture definition, with what onboarding fills in (the release,
    /// the client id and the secret reference), the issuer named as the harness configures it, and each
    /// mock API upstream pointed at the listener the harness started.
    /// </summary>
    public JsonObject EntryFor(HarnessApp app, string release)
    {
        ArgumentNullException.ThrowIfNull(app);
        JsonObject entry = FixtureFiles.AppDefinition(app.AppId);
        entry["release"] = release;

        JsonObject oauth = entry["oauth"]!.AsObject();
        oauth["issuer"] = Options.IssuerName;
        oauth["clientId"] = app.ClientId;
        oauth["clientSecretRef"] = app.SecretRef;

        JsonArray apis = entry["apis"] as JsonArray ?? [];
        entry["apis"] = WithUpstreams(apis);

        // Only the fragments the harness registered, in the definition's order (#1007).
        JsonArray fragments = [];
        foreach (JsonObject fragment in (entry["fragments"] as JsonArray ?? []).OfType<JsonObject>())
        {
            string fragmentId = fragment["fragmentId"]!.GetValue<string>();
            if (app.Fragments.FirstOrDefault(known => known.FragmentId == fragmentId) is not { } registered)
            {
                continue;
            }

            JsonObject copy = fragment.DeepClone().AsObject();
            copy["release"] = release;
            JsonObject fragmentOauth = copy["oauth"]!.AsObject();
            fragmentOauth["issuer"] = Options.IssuerName;
            fragmentOauth["clientId"] = registered.ClientId;
            fragmentOauth["clientSecretRef"] = registered.SecretRef;
            copy["apis"] = WithUpstreams(copy["apis"] as JsonArray ?? []);
            fragments.Add(copy);
        }

        entry.Remove("fragments");
        if (fragments.Count > 0)
        {
            entry["fragments"] = fragments;
        }

        return entry;
    }

    /// <summary>
    /// An app definition (contracts/app-definition.schema.json) as an operator hands it to <c>spactl</c>:
    /// the fixture's, with <c>oauth.issuer</c> set to the harness's issuer and each mock API upstream
    /// pointed at the listener the harness started, as an operator sets the cell's values on a team's
    /// draft (#1516). Nothing is registered at the provider and no secret is written. A fragment's APIs
    /// are left as the fixture gives them.
    /// </summary>
    public JsonObject DefinitionFor(string appId)
    {
        JsonObject definition = FixtureFiles.AppDefinition(appId);
        definition["oauth"]!["issuer"] = Options.IssuerName;
        definition["apis"] = WithUpstreams(definition["apis"] as JsonArray ?? []);
        return definition;
    }

    /// <summary>Each mock API upstream pointed at the listener the harness started, and the echo API added.</summary>
    private JsonArray WithUpstreams(JsonArray apis)
    {
        foreach (JsonObject api in apis.OfType<JsonObject>())
        {
            if (api["name"]?.GetValue<string>() is { } name && upstreamsByApi.TryGetValue(name, out string? upstream))
            {
                api["upstream"] = upstream;
            }
        }

        if (Options.EchoApi is { } echoApi && !apis.OfType<JsonObject>().Any(api => api["name"]?.GetValue<string>() == echoApi))
        {
            apis.Add(new JsonObject { ["name"] = echoApi, ["upstream"] = upstreamsByApi[echoApi], ["timeoutSeconds"] = 30 });
        }

        return apis;
    }

    /// <summary>Carries each fragment's live release from <paramref name="from"/> onto the same fragment of <paramref name="to"/>.</summary>
    private static void KeepFragmentReleases(JsonObject from, JsonObject to)
    {
        foreach (JsonObject fragment in (to["fragments"] as JsonArray ?? []).OfType<JsonObject>())
        {
            string fragmentId = fragment["fragmentId"]!.GetValue<string>();
            if ((from["fragments"] as JsonArray ?? []).OfType<JsonObject>()
                .FirstOrDefault(old => old["fragmentId"]?.GetValue<string>() == fragmentId)?["release"]?.GetValue<string>() is { } release)
            {
                fragment["release"] = release;
            }
        }
    }

    public async ValueTask DisposeAsync()
    {
        // A replace a test froze and never let go would hold its host's shutdown for the whole drain.
        SessionStore?.Resume();
        try
        {
            foreach (GatewayHost host in hosts)
            {
                await host.DisposeAsync();
            }

            await MockApi.DisposeAsync();
            await echoListener.DisposeAsync();
        }
        finally
        {
            // After the hosts, whose shutdown lines are rendered lines too, and before the provider, which
            // the sweep never reads after disposal (#1696 Q8).
            SweepSource.Freeze();
            await Idp.DisposeAsync();
            registryWrites.Dispose();
        }
    }

    private Dictionary<string, string> upstreamsByApi = new(StringComparer.Ordinal);

    /// <summary>
    /// Gives an app a client at the provider and its secret where the gateway reads it, and each of
    /// <paramref name="fragmentIds"/> a client of its own, registered with the callback
    /// <c>/signin-oidc/{fragmentId}</c> on the shell's host and its own secret (#961, "Composition").
    /// A shell with fragments has every one of its clients, the shell's included, admitted on each mock
    /// API listener its entry names, shell and fragments alike: one upstream serving the shell's and a
    /// fragment's clients (#998). A route-level admission a test adds
    /// (<c>MockApi.AdmissionOf(name).Admit(clientId, route)</c>) then narrows one route. Under
    /// <see cref="GatewayHarnessOptions.ConfiguredMockApiAdmission"/> nothing is admitted here (#1930).
    /// </summary>
    private HarnessApp Register(string appId, IReadOnlyList<string>? fragmentIds = null)
    {
        string host = FixtureFiles.AppDefinition(appId)["host"]!.GetValue<string>();
        HarnessApp app = new(
            appId,
            host,
            new Uri("https://" + host + "/"),
            ClientIdFor(appId),
            // Random per run, so a secret seen in a log line is this run's and no other's (N-16).
            "secret-" + appId + "-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16)),
            $"ssm:/spa-platform/harness/apps/{appId}/client-secret:1");

        Idp.AddClient(
            app.ClientId,
            app.ClientSecret,
            app.Url("/signin-oidc").ToString(),
            // The standard profile returns to the signout callback; the Cognito profile lands on / (ADR-0011).
            [app.Url("/signout-callback-oidc").ToString(), app.Url("/").ToString()]);
        SetSecret(app.SecretRef, app.ClientSecret, CanaryKinds.AppClientSecret);

        if (fragmentIds is { Count: > 0 })
        {
            JsonObject definition = FixtureFiles.AppDefinition(appId);
            List<HarnessFragment> fragments = [];
            foreach (string fragmentId in fragmentIds)
            {
                HarnessFragment fragment = new(
                    fragmentId,
                    ClientIdFor(appId, fragmentId),
                    "secret-" + appId + "-" + fragmentId + "-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16)),
                    $"ssm:/spa-platform/harness/apps/{appId}/fragments/{fragmentId}/client-secret:1");
                Idp.AddClient(
                    fragment.ClientId,
                    fragment.ClientSecret,
                    app.Url("/signin-oidc/" + fragmentId).ToString(),
                    [app.Url("/signout-callback-oidc").ToString(), app.Url("/").ToString()]);
                SetSecret(fragment.SecretRef, fragment.ClientSecret, CanaryKinds.FragmentClientSecret);
                fragments.Add(fragment);
            }

            app = app with { Fragments = [.. fragments] };

            IEnumerable<string> apiNames = (definition["apis"] as JsonArray ?? [])
                .Concat((definition["fragments"] as JsonArray ?? []).OfType<JsonObject>().SelectMany(f => f["apis"] as JsonArray ?? []))
                .OfType<JsonObject>()
                .Select(api => api["name"]!.GetValue<string>())
                .Where(MockApiListeners.Contains)
                .Distinct(StringComparer.Ordinal);

            // Under the configured admission the mock API's own options decided who is admitted (#1930).
            foreach (string name in Options.ConfiguredMockApiAdmission ? [] : apiNames)
            {
                MockApi.AdmissionOf(name).Admit(app.ClientId);
                foreach (HarnessFragment fragment in fragments)
                {
                    MockApi.AdmissionOf(name).Admit(fragment.ClientId);
                }
            }
        }

        apps[appId] = app;
        return app;
    }

    /// <summary>
    /// The mock API's configuration under <see cref="GatewayHarnessOptions.ConfiguredMockApiAdmission"/>:
    /// the keys the platform root gives the container, <c>__</c> read as <c>:</c>, and no other. As there,
    /// <c>MockApi:FragmentClients</c> lists the own client of each app that has fragments beside its
    /// fragments' (#1932) and is present and empty with no fragment, and the metadata address is left for the
    /// mock API to derive from the issuer. Harness/MockApiAdmissionTests holds the keys to the root's.
    /// </summary>
    internal static Dictionary<string, string?> MockApiConfiguration(string issuer, GatewayHarnessOptions options) =>
        new(StringComparer.Ordinal)
        {
            ["MockApi:Issuer"] = issuer,
            ["MockApi:App1Client"] = ClientIdFor("app1"),
            ["MockApi:App2Client"] = ClientIdFor("app2"),
            ["MockApi:FragmentClients"] = string.Join(
                ',',
                options.Fragments.Where(app => app.Value.Count > 0).SelectMany(
                    app => app.Value.Select(fragmentId => ClientIdFor(app.Key, fragmentId)).Prepend(ClientIdFor(app.Key)))),
        };

    /// <summary>
    /// The mock API's listeners, by the API names the fixture definitions give them, read from
    /// <c>MockApiOptions.Default</c> so a listener added there is an upstream here too: each is an upstream
    /// of the cell. Which clients each admits: <see cref="GatewayHarnessOptions.ConfiguredMockApiAdmission"/>.
    /// The names do not depend on the issuer or the clients, so those are left empty.
    /// </summary>
    private static readonly string[] MockApiListeners =
        [.. MockApiOptions.Default(string.Empty, string.Empty, string.Empty, string.Empty).Listeners.Select(listener => listener.Name)];

    /// <summary>
    /// The client id the provider issues a fragment, <c>client-{appId}-{fragmentId}</c>: distinct from every
    /// other fragment's and from the shell's of every fixture app, none of whose ids has that form.
    /// </summary>
    public static string ClientIdFor(string appId, string fragmentId) => "client-" + appId + "-" + fragmentId;

    /// <summary>The client id the provider issues an app. Fixed per appId, so the mock API can admit it before it exists.</summary>
    public static string ClientIdFor(string appId) => "client-" + appId;

    private static MemoryStream Utf8(string text) => new(Encoding.UTF8.GetBytes(text));
}

/// <summary>One app as the harness set it up: its host, and its client at the test provider.</summary>
public sealed record HarnessApp(
    string AppId,
    string Host,
    Uri Origin,
    string ClientId,
    string ClientSecret,
    string SecretRef)
{
    /// <summary>The fragments the harness registered for this app, in the order its entry lists them.</summary>
    public ImmutableArray<HarnessFragment> Fragments { get; init; } = [];

    /// <summary>The fragment with this id.</summary>
    public HarnessFragment Fragment(string fragmentId) =>
        Fragments.FirstOrDefault(fragment => fragment.FragmentId == fragmentId)
        ?? throw new KeyNotFoundException($"{AppId} has no fragment {fragmentId} in the harness.");

    /// <summary>A URL on the app's host.</summary>
    public Uri Url(string path) => new(Origin, path);

    /// <summary>Names the app without its secret, so it is safe in assertion output.</summary>
    public override string ToString() => $"{AppId} ({Host}, {ClientId})";
}

/// <summary>One fragment of a shell as the harness set it up: its client at the test provider.</summary>
public sealed record HarnessFragment(string FragmentId, string ClientId, string ClientSecret, string SecretRef)
{
    /// <summary>Names the fragment without its secret, so it is safe in assertion output.</summary>
    public override string ToString() => $"{FragmentId} ({ClientId})";
}
