namespace Platform.Registry;

/// <summary>
/// One finding against a registry document or an app definition. <paramref name="Path"/> is a JSON
/// pointer into the document (<c>/apps/1/host</c>), empty for the document itself.
///
/// A message names values the registry already publishes (an appId, a host, an upstream origin), never
/// anything read from a secret: the registry carries only <c>clientSecretRef</c>, a reference (ADR-0003).
/// </summary>
/// <param name="Rule">One of <see cref="RegistryRules"/>, so a caller can tell findings apart without parsing text.</param>
public sealed record RegistryIssue(string Rule, string Path, string Message)
{
    public override string ToString() => $"{(Path.Length == 0 ? "/" : Path)}: {Message} [{Rule}]";
}

/// <summary>
/// The rule each <see cref="RegistryIssue"/> reports. Apart from <see cref="Schema"/>,
/// <see cref="NotJson"/> and <see cref="PunycodeHost"/>, which is the proxy library's rule, each is one
/// row of contracts/README.md, "Rules that JSON Schema cannot express".
/// </summary>
public static class RegistryRules
{
    /// <summary>The bytes are not one JSON value, or an object names a property twice.</summary>
    public const string NotJson = "not-json";

    /// <summary>The document does not match its contract schema.</summary>
    public const string Schema = "schema";

    public const string RevisionNotGreater = "revision-not-greater";
    public const string DuplicateAppId = "duplicate-app-id";
    public const string DuplicateHost = "duplicate-host";
    public const string DuplicateClientId = "duplicate-client-id";
    public const string DuplicateApiName = "duplicate-api-name";
    public const string HostSuffixNotAllowed = "host-suffix-not-allowed";
    public const string UpstreamNotAllowed = "upstream-not-allowed";
    public const string UnknownIssuer = "unknown-issuer";
    public const string PortOutOfRange = "port-out-of-range";

    /// <summary>
    /// A <c>host</c> holding <c>xn--</c>, for which the proxy library refuses its whole configuration
    /// (<see cref="HostPolicy.IsPunycode"/>; #1980).
    /// </summary>
    public const string PunycodeHost = "punycode-host";

    /// <summary>A <c>fragmentId</c> repeated within one entry (the fragments spec, #961; #992).</summary>
    public const string DuplicateFragmentId = "duplicate-fragment-id";

    /// <summary>A fragment's <c>oauth.issuer</c> differs from its shell's: one issuer per host (#961; #992).</summary>
    public const string FragmentIssuerMismatch = "fragment-issuer-mismatch";

    /// <summary>
    /// An entry lists more fragments than <c>Policy:FragmentsPerShell</c> allows
    /// (<see cref="Platform.Abstractions.PlatformPolicy.FragmentsPerShell"/>). Configuration only: the
    /// schema sets no <c>maxItems</c> (#961; #992).
    /// </summary>
    public const string FragmentsPerShellExceeded = "fragments-per-shell-exceeded";

    /// <summary>
    /// The README row "A schema-valid integer the platform cannot hold or apply": a <c>revision</c>
    /// beyond Int64; a <c>timeoutSeconds</c> above the schema's <c>maximum</c>, the longest timeout the
    /// proxy applies as written (ADR-0019); or a <c>timeoutSeconds</c> or <c>lifetimeMinutes</c> the schema
    /// engine accepts as an integer that is not exactly a whole number. The schema enforces that maximum;
    /// this id rather than <see cref="Schema"/> tells a caller the limit is the platform's, not the
    /// document format's.
    /// Reported rather than thrown, so a caller always gets a <see cref="RegistryValidation"/>.
    /// </summary>
    public const string IntegerOutOfRange = "integer-out-of-range";

    /// <summary>A warning, not an error: upstream-contract.md, "One token per app".</summary>
    public const string MultipleUpstreamOrigins = "multiple-upstream-origins";
}
