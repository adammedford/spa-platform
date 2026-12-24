using Microsoft.Extensions.DependencyInjection;
using Platform.Testing;

namespace Gateway.TestHarness;

/// <summary>How one <see cref="GatewayHarness"/> is set up. The defaults are the two-app hermetic cell.</summary>
public sealed record GatewayHarnessOptions
{
    /// <summary>
    /// The apps in the first registry revision, by fixture appId. Each is built from its definition under
    /// <c>fixtures/apps/</c> and served from <c>fixtures/spa/{appId}</c>. App 3 is left out so F-07 can
    /// onboard it with <see cref="GatewayHarness.OnboardAsync"/>.
    /// </summary>
    public IReadOnlyList<string> Apps { get; init; } = ["app1", "app2"];

    /// <summary>
    /// The fragments each app of <see cref="Apps"/> carries in the first registry revision, by appId, as
    /// fragment ids of its definition (<c>fixtures/fragments/{appId}.json</c>), in the order the entry
    /// lists them. An app not named here carries none, whatever its definition lists. Each fragment gets
    /// its own client at the test provider, its callback <c>/signin-oidc/{fragmentId}</c> and its own
    /// secret, and its release under <c>apps/{appId}/fragments/{fragmentId}/releases/</c> (#1007, part
    /// of #961). The default is none, so every suite before fragments sees the cell it had.
    /// </summary>
    public IReadOnlyDictionary<string, IReadOnlyList<string>> Fragments { get; init; } =
        new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal);

    /// <summary>
    /// A cell with one shell, <c>shell</c>, carrying the first <paramref name="count"/> fragments its
    /// fixture definition lists. At most five: the policy's cap per shell (<c>PlatformPolicy.FragmentsPerShell</c>).
    /// </summary>
    public static GatewayHarnessOptions Shell(int count) => new()
    {
        Apps = ["shell"],
        Fragments = new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal)
        {
            ["shell"] = [.. ShellFragmentIds.Take(count)],
        },
    };

    /// <summary>The fragment ids of <c>fixtures/fragments/shell.json</c>, in its order, read from the file.</summary>
    public static IReadOnlyList<string> ShellFragmentIds { get; } =
        [.. FixtureFiles.AppDefinition("shell")["fragments"]!.AsArray().Select(fragment => fragment!["fragmentId"]!.GetValue<string>())];

    /// <summary>The release every app is published under.</summary>
    public string Release { get; init; } = "2026-10-10.1";

    /// <summary>The issuer name in platform configuration (<c>Issuers:{name}</c>), which every entry names.</summary>
    public string IssuerName { get; init; } = "test-idp";

    /// <summary>
    /// The identity provider profile for the issuer: <c>standard</c> or <c>cognito</c>
    /// (contracts/platform-config.schema.json). <c>cognito</c> also has the test provider advertise
    /// Cognito's logout rather than an <c>end_session_endpoint</c>.
    /// </summary>
    public string Profile { get; init; } = "standard";

    /// <summary>
    /// An API of this name, upstream the echo listener, is added to every app, so the proxy suites can read
    /// what reached an upstream (N-11, N-12). Null adds none.
    /// </summary>
    public string? EchoApi { get; init; } = "echo";

    /// <summary>
    /// <c>ForwardedHeaders:TrustedNetworks</c>. The default trusts the harness's stand-in for the load
    /// balancer, which connects from 127.0.0.1. N-09 sets a network the harness is not in, so the same
    /// headers then come from an untrusted sender.
    /// </summary>
    public IReadOnlyList<string> TrustedNetworks { get; init; } = ["127.0.0.1/32"];

    /// <summary>
    /// The clock for the gateway and the test identity provider, or null for the system clock. The mock
    /// API validates token lifetimes on the system clock, which the harness cannot change, so a fake clock
    /// should start at the real time if API calls must succeed.
    /// </summary>
    public TimeProvider? Clock { get; init; }

    /// <summary>
    /// The test identity provider's clock alone, in place of <see cref="Clock"/> there, or null for
    /// <see cref="Clock"/>. A <see cref="HoldingClock"/> here holds the provider's delays until a test
    /// releases them, while the gateway's own timers run (#1007, F-35).
    /// </summary>
    public TimeProvider? IdpClock { get; init; }

    /// <summary>More gateway configuration, applied over the harness's own. A null value removes nothing: it sets an empty value.</summary>
    public IReadOnlyDictionary<string, string?> Configuration { get; init; } = new Dictionary<string, string?>();

    /// <summary>More service replacements, applied after the harness's own.</summary>
    public Action<IServiceCollection>? ConfigureServices { get; init; }

    /// <summary>
    /// How many gateway hosts start with the harness (#345). More than one needs a
    /// <see cref="KeyRing"/> other than <see cref="KeyRingSharing.FrameworkDefault"/>: two hosts on the
    /// framework's default ring would share or not share it by accident of the machine.
    /// </summary>
    public int Hosts { get; init; } = 1;

    /// <summary>
    /// The key ring. Anything but <see cref="KeyRingSharing.FrameworkDefault"/> also gives every host the
    /// harness's one <see cref="SwitchableSessionStore"/> and one <see cref="RecordingRefreshLeases"/>, and a
    /// deterministic instance id (<see cref="InstanceIds"/>), which is the cell as P2-5 proves it.
    /// </summary>
    public KeyRingSharing KeyRing { get; init; } = KeyRingSharing.FrameworkDefault;

    /// <summary>
    /// When set, with <see cref="KeyRing"/> set, each host gets a refresh-lease table of its own in place of
    /// the cell's one: two tasks sharing no refresh lease, as before plan row P2-3, which is the control of
    /// its fifty-call row (#346). <see cref="GatewayHarness.RefreshLeases"/> is then null.
    /// </summary>
    public bool RefreshLeasesPerHost { get; init; }

    /// <summary>The instance ids the hosts get, in the order they start, when <see cref="KeyRing"/> is set.</summary>
    public IReadOnlyList<string> InstanceIds { get; init; } = ["host-a", "host-b", "host-c", "host-d"];

    /// <summary>
    /// How the cell's bucket answers a key it does not hold. <see cref="MissingKeyAnswer.AmbiguousRefusal"/>
    /// is the deployed answer: the task role grants <c>s3:GetObject</c> and no <c>s3:ListBucket</c>, so S3
    /// answers a missing key with 403 and the store raises a refusal (change request
    /// contracts/changes/issue-381-object-read-refusal.md, items 1 and 2). The default is the confirmed
    /// absence every suite before #429 ran against.
    /// </summary>
    public MissingKeyAnswer MissingKeys { get; init; } = MissingKeyAnswer.ConfirmedAbsence;

    /// <summary>
    /// Whether the first registry revision is in the bucket before the gateway starts. False starts every
    /// host with no snapshot live, as a task starts in a cell whose registry has not been published or
    /// cannot be read: <c>/readyz</c> answers 503 until a revision goes live (#429).
    /// </summary>
    public bool RegistryAtStart { get; init; } = true;

    /// <summary>
    /// Whether the gateway reads client secrets through the real source (#1516). When set, each host
    /// registers its own <c>ParameterStoreClientSecretSource</c> over one <see cref="ParameterStoreStub"/>,
    /// <see cref="GatewayHarness.SecretParameters"/>, shared by every host: the per-host cache of the real
    /// source and one store for the cell, so a parameter deleted while an app is live breaks only a host
    /// started afterwards. The harness writes each secret it mints into that stub at the version its
    /// reference pins, as well as into <see cref="GatewayHarness.Secrets"/>, which no host then reads.
    /// The default is the one <see cref="FakeClientSecretSource"/> every host shares, which caches
    /// nothing and cannot show a per-host cache.
    /// </summary>
    public bool SecretsThroughParameterStore { get; init; }

    /// <summary>
    /// Whether the mock API starts with the admission a deployed task's configuration gives it. When set,
    /// the harness builds the <c>MockApi:</c> keys the platform root sets (<c>mock_api_configuration</c> in
    /// <c>infra/envs/poc/platform/main.tf</c>) and starts from <c>MockApiOptions.FromConfiguration</c>, as
    /// <c>fixtures/MockApi/Program.cs</c> does: the orders and reports listeners admit app 1's and app 2's
    /// client respectively, and every fragment of <see cref="Fragments"/> is admitted on <c>/pad</c> of
    /// both listeners and on no other route (#1662).
    ///
    /// <para>It copies the root's keys, not every value. The root's <c>MockApi__FragmentClients</c> also
    /// lists the own client of each app that has fragments (#1932); here it lists the fragments' clients
    /// alone, so the shell of <see cref="Shell"/> is admitted on no route (#1930).</para>
    ///
    /// <para>The harness then admits nobody itself. A client registered or rotated after the start, unless
    /// those keys already name it (app 2's always do), is refused until the test admits it through
    /// <c>MockApi.AdmissionOf</c>. With a fragment configured,
    /// <c>/pad</c> has an admission of its own, so a client is admitted there with
    /// <c>Admit(clientId, "/pad")</c> and not by the listener's list. The default is the wide admission of
    /// #998: a shell's client and its fragments' are each admitted on every route of each listener the
    /// shell's entry names. The echo listener is not the mock API and admits anyone either way.</para>
    /// </summary>
    public bool ConfiguredMockApiAdmission { get; init; }

    /// <summary>Two hosts over one ring, one session store and one lease table: the cell of plan row P2-5.</summary>
    public static GatewayHarnessOptions TwoHosts => new() { Hosts = 2, KeyRing = KeyRingSharing.OneParameterStore };
}
