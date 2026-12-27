using Platform.Abstractions;

namespace Platform.Registry.Tests;

/// <summary>
/// The canonical registry documents, one per <c>schemaVersion</c>, in <c>contracts/registry-corpus/</c>
/// (ADR-0047 decision 3; #1774). Every one validates. The documents at 1 and 2 are pinned by name to the
/// app definition and the fingerprint they give, so a change to how an older <c>schemaVersion</c> parses
/// fails here; a later document is pinned by the ticket that adds its version.
/// </summary>
public sealed class RegistryCorpusTests
{
    private const string Version1 = "schema-version-1.example.json";
    private const string Version2 = "schema-version-2.example.json";

    public static TheoryData<string> Documents() =>
        [.. Directory.GetFiles(Examples.PathOf("registry-corpus"), "*.example.json").Select(path => Path.GetFileName(path)!).Order(StringComparer.Ordinal)];

    [Theory]
    [MemberData(nameof(Documents))]
    public void Every_canonical_document_validates(string name)
    {
        RegistryValidation validation = Validate(name);

        Assert.True(validation.IsValid, string.Join('\n', validation.Errors));
        Assert.NotEmpty(validation.Apps);
    }

    [Fact]
    public void The_document_at_schemaVersion_1_gives_the_app_definition_it_always_gave()
    {
        AppDefinition app = OnlyApp(Version1);

        AssertShell(app);
        Assert.Empty(app.Fragments);
    }

    [Fact]
    public void The_document_at_schemaVersion_2_gives_the_app_definition_it_always_gave()
    {
        AppDefinition app = OnlyApp(Version2);

        AssertShell(app);
        FragmentDefinition fragment = Assert.Single(app.Fragments);
        Assert.Equal("reports", fragment.FragmentId);
        Assert.Equal("2026-10-12.1", fragment.Release);
        Assert.Equal("entry.js", fragment.Entry);
        AssertOAuth(fragment.OAuth, "2example34567890", "ssm:/spa-platform/poc/apps/app1/fragments/reports/client-secret:1",
            ["openid", "https://reports.spa-poc.test/read"], "https://reports.spa-poc.test");
        Assert.Equal([new ApiDefinition("reports", new Uri("http://127.0.0.1:5081"), TimeSpan.FromSeconds(20))], fragment.Apis);
        AssertCsp(fragment.Csp, "https://images.spa-poc.test");
    }

    // The digests are of each entry's canonical JSON, members sorted and no whitespace, taken outside the
    // code under test: python3's json.dumps(entry, sort_keys=True, separators=(",", ":")), then SHA-256.
    [Theory]
    [InlineData(Version1, "sha256:b4441d6354b03e9fab5b5075e7e8faabe2bea8a8b7d300bcb9d32271c73022c6")]
    [InlineData(Version2, "sha256:ef8394a88e18f5effc79443b26632bd6f4bfb42385bcf511db4ce7f61c36a9d8")]
    public void The_entry_keeps_its_fingerprint(string name, string fingerprint) =>
        Assert.Equal(fingerprint, OnlyApp(name).Fingerprint);

    private static RegistryValidation Validate(string name) =>
        RegistryValidator.Validate(Examples.Text(Path.Combine("registry-corpus", name)), Examples.Policy(), null);

    private static AppDefinition OnlyApp(string name) => Assert.Single(Validate(name).Apps);

    /// <summary>The shell both documents carry. Field by field: the definition's collections compare by reference.</summary>
    private static void AssertShell(AppDefinition app)
    {
        Assert.Equal("app1", app.AppId);
        Assert.Equal("app1.spa-poc.test:8443", app.Host);
        Assert.Equal("2026-10-10.1", app.Release);
        AssertOAuth(app.OAuth, "1example23456789", "ssm:/spa-platform/poc/apps/app1/client-secret:1",
            ["openid", "profile", "https://orders.spa-poc.test/read"], "https://orders.spa-poc.test");
        Assert.Equal([new ApiDefinition("orders", new Uri("http://127.0.0.1:5080"), TimeSpan.FromSeconds(30))], app.Apis);
        AssertCsp(app.Csp, "data:");
        Assert.Equal(TimeSpan.FromMinutes(480), app.SessionLifetime);
    }

    private static void AssertOAuth(OAuthDefinition oauth, string clientId, string secretRef, string[] scopes, string resource)
    {
        Assert.Equal("cognito-poc", oauth.Issuer);
        Assert.Equal(clientId, oauth.ClientId);
        Assert.Equal(secretRef, oauth.ClientSecretRef);
        Assert.Equal(scopes, oauth.Scopes);
        Assert.Equal(resource, oauth.Resource);
    }

    private static void AssertCsp(IReadOnlyDictionary<string, System.Collections.Immutable.ImmutableArray<string>> csp, string imgSrc)
    {
        KeyValuePair<string, System.Collections.Immutable.ImmutableArray<string>> only = Assert.Single(csp);
        Assert.Equal("img-src", only.Key);
        Assert.Equal([imgSrc], only.Value);
    }
}
