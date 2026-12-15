namespace Gateway.TestHarness;

/// <summary>
/// One value that may never reach a log line (N-16; #1696 Q3), tagged with its kind: a value the
/// harness minted or saw issued, or one a suite planted or a test sent. The kind is a short phrase
/// fixed where the value was recorded, and it is all a failure says about the value.
///
/// <para><see cref="Value"/> is internal to the harness's assembly: a test builds a canary but cannot
/// read one back, so no test assertion can quote a value. <see cref="ToString"/> returns the kind, so
/// a canary in assertion output names what it is and never what it holds.</para>
/// </summary>
public sealed record Canary
{
    public Canary(string kind, string value)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(kind);
        ArgumentNullException.ThrowIfNull(value);
        Kind = kind;
        Value = value;
    }

    /// <summary>What the value is, e.g. "a refresh token"; never the value.</summary>
    public string Kind { get; }

    /// <summary>The value searched for. Internal, so a test cannot quote it (#1696 Q3).</summary>
    internal string Value { get; }

    /// <summary>The kind, never the value.</summary>
    public override string ToString() => Kind;
}

/// <summary>The kinds the harness records, each fixed at its recording site (#1696, "Each value carries its kind").</summary>
public static class CanaryKinds
{
    /// <summary>A client secret the harness minted for an app, at registration or at rotation.</summary>
    public const string AppClientSecret = "an app's client secret";

    /// <summary>A client secret the harness minted for a fragment, at registration or at rotation.</summary>
    public const string FragmentClientSecret = "a fragment's client secret";

    /// <summary>An access token the test identity provider issued.</summary>
    public const string AccessToken = "an access token";

    /// <summary>A refresh token the test identity provider issued.</summary>
    public const string RefreshToken = "a refresh token";

    /// <summary>
    /// A client secret the gateway read, or a test put in the parameter-store double, that the harness did
    /// not mint: one a test put through the harness's public secret tables itself (#1696 Q1).
    /// </summary>
    public const string TestSetClientSecret = "a client secret a test set";

    /// <summary>A session key the gateway's session store handed out on create (#1696 Q2).</summary>
    public const string SessionKey = "a session key";

    /// <summary>An ID token in a ticket the gateway wrote to its session store (#1696 Q2).</summary>
    public const string IdToken = "an ID token";

    /// <summary>The value of the gateway's session cookie, as a response set it (#1696 Q15).</summary>
    public const string SessionCookie = "the session cookie";

    /// <summary>The value of the gateway's antiforgery cookie, as a response set it (#1696 Q15).</summary>
    public const string AntiforgeryCookie = "the antiforgery cookie";

    /// <summary>
    /// The value of any other cookie a response set. Never named by the cookie: a name can carry an
    /// identifier, as the correlation and nonce cookies' names do, and the kind is printed in failures.
    /// </summary>
    public const string OtherCookie = "another cookie";

    /// <summary>The identifier in a correlation cookie's name, after the gateway's prefix (#1696 Q15).</summary>
    public const string CorrelationCookieSuffix = "a correlation cookie's name suffix";

    /// <summary>The identifier in a nonce cookie's name, after the gateway's prefix (#1696 Q15).</summary>
    public const string NonceCookieSuffix = "a nonce cookie's name suffix";

    /// <summary>The <c>code</c> of a redirect's location: an authorization code the provider issued.</summary>
    public const string AuthorizationCode = "an authorization code";

    /// <summary>The <c>state</c> of a redirect's location, to the provider or back from it.</summary>
    public const string State = "a state";

    /// <summary>The <c>c</c> of a redirect's location: a fragment chain's continuation (#961).</summary>
    public const string Continuation = "a continuation";

    /// <summary>The <c>id_token_hint</c> of a logout redirect's location.</summary>
    public const string IdTokenHint = "an ID token hint";
}

/// <summary>
/// Which form of a log line a never-logged search reads (dbb5b606, #146; #1696 Q11).
/// </summary>
public enum LogReading
{
    /// <summary>
    /// The line as the console formatter rendered it: the bytes the deployed log stream would carry,
    /// after the platform's formatter dropped floored categories, redacted credential-named state, cut
    /// query strings and reduced an exception to its type. N-16's run-wide verdict reads this form.
    /// </summary>
    Rendered,

    /// <summary>
    /// The rendered line, and the record's text as well: the pre-formatter message with the exception
    /// and its inner exceptions (<c>CapturedLine.Text</c>). Stricter than the deployed stream, so a
    /// caller asks for it by name for its own harness; a disposed harness keeps no record text (#1696 Q8).
    /// </summary>
    RenderedAndText,
}
