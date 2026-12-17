using Gateway.TestHarness;

namespace Gateway.SecurityTests.Negative;

/// <summary>
/// The credentials this suite plants (N-16): the five kinds the row names that no harness mints or
/// sees issued, so the suite sends them itself, each on the request shape where it would do damage
/// (<see cref="CanaryTests"/>). Each is tagged with <see cref="Run"/>, a value minted once per test
/// process, so a line carrying one is a leak and not a coincidence.
///
/// <para>The suite holds the values only to send them. What is searched for, and where, is the
/// harness's: <see cref="SuiteSweep"/> plants <see cref="Planted"/> in <see cref="RunSweep.Default"/>,
/// which also holds every secret each harness minted and every token its provider issued (#1696).
/// A <see cref="Canary"/> prints its kind, never its value, so an assertion over one cannot quote it.</para>
/// </summary>
internal static class Canaries
{
    /// <summary>This run's tag. Random, so a canary cannot match a word in a message by accident.</summary>
    private static readonly string Run = Guid.NewGuid().ToString("N");

    /// <summary>A session cookie's value, as a browser would send it.</summary>
    public static string Cookie { get; } = "canary-cookie-" + Run;

    /// <summary>A bearer token the caller sends, which no upstream and no log may see.</summary>
    public static string Token { get; } = "canary-token-" + Run;

    /// <summary>An antiforgery token in <c>X-CSRF-TOKEN</c>.</summary>
    public static string Csrf { get; } = "canary-csrf-" + Run;

    /// <summary>An authorization code in a query string (contracts/telemetry.md -> Why query strings are dropped).</summary>
    public static string Code { get; } = "canary-code-" + Run;

    /// <summary>An OAuth <c>state</c> in a query string.</summary>
    public static string State { get; } = "canary-state-" + Run;

    /// <summary>The kind each planted canary is searched for under, which is all a failure says of it.</summary>
    public static class Kinds
    {
        public const string Cookie = "a planted cookie value";
        public const string Token = "a planted bearer token";
        public const string Csrf = "a planted CSRF token";
        public const string Code = "a planted authorization code";
        public const string State = "a planted OAuth state";

        /// <summary>The five, as the row names them.</summary>
        public static IReadOnlyList<string> All { get; } = [Cookie, Token, Csrf, Code, State];
    }

    /// <summary>The five planted canaries, each under its own kind, as the run-wide sweep searches for them.</summary>
    public static IReadOnlyList<Canary> Planted { get; } =
    [
        new(Kinds.Cookie, Cookie),
        new(Kinds.Token, Token),
        new(Kinds.Csrf, Csrf),
        new(Kinds.Code, Code),
        new(Kinds.State, State),
    ];
}
