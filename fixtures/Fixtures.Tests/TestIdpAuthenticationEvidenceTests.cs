using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.IdentityModel.Tokens;
using TestIdp;

namespace Fixtures.Tests;

/// <summary>
/// What a hermetic phishing-resistant sign-in is proven with (#1906): the provider records the
/// <c>acr_values</c> a client asked for, puts the evidence a test set on the ID token, and refuses on demand
/// with <c>unmet_authentication_requirements</c>. It never decides whether evidence suffices (Q1844.1).
/// </summary>
public sealed class TestIdpAuthenticationEvidenceTests
{
    [Fact]
    public async Task The_raw_acr_values_are_recorded_and_null_when_none_was_sent()
    {
        // Mutation: recording null whatever the request sent turns this red; so does splitting or trimming the value.
        const string sent = " phr  phrh urn:example:loa:3 ";
        await using var harness = await IdpHarness.StartAsync();
        var query = IdpHarness.AuthorizeQuery(Pkce.Challenge(Pkce.NewVerifier()));
        query["acr_values"] = sent;

        using var asked = await harness.AuthorizeAsync(query);
        await harness.CodeAsync(Pkce.Challenge(Pkce.NewVerifier()));

        Assert.Equal(HttpStatusCode.Redirect, asked.StatusCode);
        Assert.Equal(new string?[] { sent, null }, harness.Idp.Authorizations.Select(a => a.AcrValues));
    }

    [Fact]
    public async Task With_nothing_set_an_id_token_carries_the_claims_it_always_has()
    {
        // Mutation: emitting an unset acr as an empty string, or an unset amr as an empty array, turns this red.
        await using var harness = await IdpHarness.StartAsync();

        var login = await harness.LoginAsync();

        Assert.Equal(
            ["at_hash", "aud", "auth_time", "email", "exp", "iat", "iss", "jti", "name", "nbf", "nonce", "sub", "token_use"],
            Payload(login.IdToken).EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
    }

    [Theory]
    [InlineData("phr", null, "\"phr\"", null)]
    [InlineData(null, new[] { "hwk" }, null, "[\"hwk\"]")]
    [InlineData("urn:example:loa:3", new[] { "pwd", "mfa", "hwk" }, "\"urn:example:loa:3\"", "[\"pwd\",\"mfa\",\"hwk\"]")]
    public async Task The_evidence_a_test_sets_is_on_the_id_token_alone(string? acr, string[]? amr, string? acrJson, string? amrJson)
    {
        // Mutation: emitting a one-element amr as a bare string turns the second case red; adding either claim
        // to the access token turns every case that sets it red.
        await using var harness = await IdpHarness.StartAsync();
        harness.Idp.Faults.Acr = acr;
        harness.Idp.Faults.Amr = amr;

        var login = await harness.LoginAsync();

        Assert.Equal((acrJson, amrJson), Evidence(login.IdToken));
        Assert.Equal((null, null), Evidence(login.AccessToken));
    }

    [Fact]
    public async Task Evidence_changed_after_a_code_is_issued_does_not_change_that_codes_id_token()
    {
        // Mutation: reading the switch at the token endpoint turns this red; so does binding the test's own
        // amr collection to the code instead of a copy, because the test changes it in place.
        await using var harness = await IdpHarness.StartAsync();
        var amr = new List<string> { "pwd", "hwk" };
        harness.Idp.Faults.Acr = "phr";
        harness.Idp.Faults.Amr = amr;
        var verifier = Pkce.NewVerifier();
        var code = await harness.CodeAsync(Pkce.Challenge(verifier));

        amr[1] = "sms";
        harness.Idp.Faults.Acr = "weak";
        var earlier = await harness.CodeGrantAsync(code, verifier);
        var later = await harness.LoginAsync();

        Assert.True(earlier.Ok, earlier.Error);
        Assert.Equal(("\"phr\"", "[\"pwd\",\"hwk\"]"), Evidence(earlier.IdToken!));
        Assert.Equal(("\"weak\"", "[\"pwd\",\"sms\"]"), Evidence(later.IdToken));
    }

    [Fact]
    public async Task The_error_switch_refuses_a_well_formed_request_on_the_way_back_and_issues_no_code()
    {
        // Mutation: dropping the description from the redirect turns this red; so does dropping the state, or
        // answering without recording the request.
        const string description = "description canary-1906 & more";
        await using var harness = await IdpHarness.StartAsync();
        harness.Idp.Faults.UnmetAuthenticationRequirements = description;
        var query = IdpHarness.AuthorizeQuery(Pkce.Challenge(Pkce.NewVerifier()), state: "opaque-state");
        query["acr_values"] = "phr";

        using var refused = await harness.AuthorizeAsync(query);

        Assert.Equal(HttpStatusCode.Redirect, refused.StatusCode);
        var location = refused.Headers.Location!;
        Assert.Equal(IdpHarness.Redirect1, location.GetLeftPart(UriPartial.Path));
        var back = QueryHelpers.ParseQuery(location.Query);
        Assert.Equal(["error", "error_description", "state"], back.Keys.Order(StringComparer.Ordinal));
        Assert.Equal("unmet_authentication_requirements", back["error"].ToString());
        Assert.Equal(description, back["error_description"].ToString());
        Assert.Equal("opaque-state", back["state"].ToString());
        var recorded = Assert.Single(harness.Idp.Authorizations);
        Assert.Equal((IdpHarness.Client1, "unmet_authentication_requirements", "phr", false),
            (recorded.ClientId, recorded.Outcome, recorded.AcrValues, recorded.Ok));

        // Switches are settable without a restart: turning it off serves the very next request.
        harness.Idp.Faults.UnmetAuthenticationRequirements = null;
        Assert.NotEmpty(await harness.CodeAsync(Pkce.Challenge(Pkce.NewVerifier())));
    }

    [Theory]
    [InlineData("client_id", "nobody", "unknown_client")]
    [InlineData("redirect_uri", "https://evil.test/signin-oidc", "unregistered_redirect_uri")]
    [InlineData("response_type", "token", "unsupported_response_type")]
    [InlineData("code_challenge", "", "pkce_required")]
    public async Task With_the_error_switch_on_a_malformed_request_is_the_same_400(string parameter, string value, string reason)
    {
        // Mutation: answering the switch above the client, redirect-URI, response-type and PKCE checks turns every case red.
        await using var harness = await IdpHarness.StartAsync();
        harness.Idp.Faults.UnmetAuthenticationRequirements = "not reached";
        var query = IdpHarness.AuthorizeQuery(Pkce.Challenge(Pkce.NewVerifier()));
        query[parameter] = value;

        using var response = await harness.AuthorizeAsync(query);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Null(response.Headers.Location);
        Assert.Equal(reason, Assert.Single(harness.Idp.Authorizations).Outcome);
    }

    [Fact]
    public async Task Evidence_changed_between_two_silent_requests_in_one_session_changes_the_second_alone()
    {
        // Mutation: leaving the evidence off a prompt=none code turns this red; so does keeping the first
        // sign-in's evidence for the session.
        await using var harness = await IdpHarness.StartAsync();
        harness.Idp.Faults.ModelProviderSession = true;
        harness.Idp.Faults.Acr = "sign-in";
        await harness.LoginAsync();

        harness.Idp.Faults.Acr = "phr";
        harness.Idp.Faults.Amr = ["pwd", "hwk"];
        var first = await SilentAsync(harness);
        harness.Idp.Faults.Acr = null;
        harness.Idp.Faults.Amr = ["sms"];
        var second = await SilentAsync(harness);

        Assert.Equal(("\"phr\"", "[\"pwd\",\"hwk\"]"), Evidence(await IdTokenAsync(harness, first)));
        Assert.Equal((null, "[\"sms\"]"), Evidence(await IdTokenAsync(harness, second)));
    }

    [Fact]
    public async Task The_error_switch_turned_on_between_two_silent_requests_refuses_the_second_alone()
    {
        // Mutation: answering the switch only when the request is not prompt=none turns this red; so does
        // recording the refused request as not silent.
        await using var harness = await IdpHarness.StartAsync();
        harness.Idp.Faults.ModelProviderSession = true;
        await harness.LoginAsync();

        var first = await SilentAsync(harness);
        harness.Idp.Faults.UnmetAuthenticationRequirements = "second hop";
        var second = await SilentAsync(harness);

        Assert.True((await harness.CodeGrantAsync(IdpHarness.QueryValue(first.Location, "code"), first.Verifier)).Ok);
        Assert.Equal("unmet_authentication_requirements", IdpHarness.QueryValue(second.Location, "error"));
        Assert.Equal("second hop", IdpHarness.QueryValue(second.Location, "error_description"));
        Assert.DoesNotContain("code", QueryHelpers.ParseQuery(second.Location.Query).Keys);
        Assert.Equal([("ok", true), ("unmet_authentication_requirements", true)],
            harness.Idp.Authorizations.Skip(1).Select(a => (a.Outcome, a.Silent)));
    }

    /// <summary>Sends one <c>prompt=none</c> request on the harness's provider session.</summary>
    private static async Task<(Uri Location, string Verifier)> SilentAsync(IdpHarness harness)
    {
        var verifier = Pkce.NewVerifier();
        var query = IdpHarness.AuthorizeQuery(Pkce.Challenge(verifier));
        query["prompt"] = "none";
        using var response = await harness.AuthorizeAsync(query);
        Assert.Equal(HttpStatusCode.Redirect, response.StatusCode);
        return (response.Headers.Location!, verifier);
    }

    /// <summary>Redeems the code a silent request was answered with.</summary>
    private static async Task<string> IdTokenAsync(IdpHarness harness, (Uri Location, string Verifier) hop)
    {
        var answer = await harness.CodeGrantAsync(IdpHarness.QueryValue(hop.Location, "code"), hop.Verifier);
        Assert.True(answer.Ok, answer.Error);
        return answer.IdToken!;
    }

    /// <summary>The JSON text of a token's <c>acr</c> and <c>amr</c>, each null when the claim is absent.</summary>
    private static (string? Acr, string? Amr) Evidence(string token)
    {
        var payload = Payload(token);
        return (Raw("acr"), Raw("amr"));

        string? Raw(string name) => payload.TryGetProperty(name, out var claim) ? claim.GetRawText() : null;
    }

    /// <summary>A token's payload as it was sent. Reading a claim through the token library would hide whether
    /// a one-element <c>amr</c> is an array or a bare string.</summary>
    private static JsonElement Payload(string token)
        => JsonDocument.Parse(Base64UrlEncoder.Decode(token.Split('.')[1])).RootElement.Clone();
}
