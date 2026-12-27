using Microsoft.AspNetCore.Http;
using Microsoft.Net.Http.Headers;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Identity.Tests;

/// <summary>
/// How many logins one browser keeps in flight on a host (#1997): ten, the one being started among
/// them. Starting another expires the login-state cookies of earlier ones. Each test is a browser with
/// one jar, which every tab on the host shares and which takes or ignores each cookie as a browser does.
/// </summary>
public sealed class LoginStateBoundTests
{
    private const string Correlation = "__Host-spa-corr.";
    private const string Nonce = "__Host-spa-nonce.";

    private static readonly AppDefinition App1 = TestApps.Entry("app1", issuer: IdentityGateway.IssuerName);
    private static readonly FragmentDefinition Orders = FragmentChainTests.Orders;
    private static readonly FragmentDefinition Billing = FragmentChainTests.Billing;
    private static readonly AppDefinition Shell = FragmentChainTests.Shell(Orders, Billing);

    /// <summary>A login for one fragment of <see cref="Shell"/>, which keeps the session it finds.</summary>
    private const string FallbackLogin = "/bff/login?fragment=billing";

    [Fact]
    public async Task Starting_an_eleventh_login_expires_the_oldest_and_keeps_the_other_nine()
    {
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1]);
        Browser browser = new(gateway, App1);
        for (int login = 0; login < 10; login++)
        {
            await browser.StartLoginAsync();
        }

        string[] before = [.. browser.Jar.Keys];
        Assert.Equal(20, before.Length);

        IdentityGateway.Answer eleventh = await browser.StartLoginAsync();

        SetCookieHeaderValue[] expired = [.. eleventh.Cookies.Where(Expired)];
        Assert.Equal(before[..2].Order(StringComparer.Ordinal), expired.Select(c => c.Name.ToString()).Order(StringComparer.Ordinal));
        Assert.All(expired, cookie =>
        {
            // What a browser requires before it takes any __Host- cookie, a deletion included
            // (RFC 6265bis, section 4.1.3.2).
            Assert.True(cookie.Secure);
            Assert.Equal("/", cookie.Path.ToString());
            Assert.False(cookie.Domain.HasValue);
        });
        Assert.Equal(2, eleventh.Cookies.Count(c => !Expired(c)));
        Assert.Equal(before[2..], browser.Jar.Keys.Take(18));
        Assert.Equal((10, 10), browser.LoginsHeld);
    }

    [Fact]
    public async Task Ten_logins_started_in_ten_tabs_all_finish()
    {
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1]);
        Browser browser = new(gateway, App1);
        List<IdentityGateway.Answer> challenges = [];
        for (int login = 0; login < 10; login++)
        {
            challenges.Add(await browser.StartLoginAsync());
        }

        foreach (IdentityGateway.Answer challenge in challenges)
        {
            IdentityGateway.Answer callback = await browser.FinishLoginAsync(challenge);

            Assert.Equal((302, "/"), (callback.Status, callback.Location));
        }

        Assert.Equal(10, gateway.Sessions.Created.Count);
        Assert.Equal((0, 0), browser.LoginsHeld);
    }

    [Theory]
    [InlineData("newest first")]
    [InlineData("shuffled")]
    public async Task In_any_cookie_order_one_challenge_brings_fifteen_logins_down_to_ten_and_the_new_one_finishes(string order)
    {
        // RFC 6265 section 4.2.2: a server cannot rely on the order. Fifteen, well over the bound, so
        // that expiring one login for each one started would not be enough.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1]);
        Browser browser = new(gateway, App1);
        await browser.StartLoginsAtOnceAsync(15);
        Assert.Equal((15, 15), browser.LoginsHeld);
        // 7 and 30 share no factor, so the stride visits each of the thirty cookies once.
        browser.Reorder(sent => order == "shuffled"
            ? Enumerable.Range(0, sent.Count).Select(i => sent[i * 7 % sent.Count])
            : sent.Reverse());

        IdentityGateway.Answer challenge = await browser.StartLoginAsync();

        Assert.Equal((10, 10), browser.LoginsHeld);
        IdentityGateway.Answer callback = await browser.FinishLoginAsync(challenge);
        Assert.Equal((302, "/"), (callback.Status, callback.Location));
        Assert.Single(gateway.Sessions.Created);
    }

    [Fact]
    public async Task Nonces_left_by_refused_logins_are_bounded_apart_from_the_correlation_cookies()
    {
        // A refused callback deletes its correlation cookie and can leave its nonce. Here the one login
        // still in flight is the oldest, so counting both kinds together would expire its correlation cookie.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1]);
        Browser browser = new(gateway, App1);
        await browser.StartLoginsAtOnceAsync(12);
        string[] nonces = [.. browser.Jar.Keys.Where(name => name.StartsWith(Nonce, StringComparison.Ordinal))];
        string pending = browser.Jar.Keys.First(name => name.StartsWith(Correlation, StringComparison.Ordinal));
        browser.Reorder(sent => sent
            .Where(c => c.Key == pending || c.Key.StartsWith(Nonce, StringComparison.Ordinal))
            .OrderBy(c => c.Key != pending));
        Assert.Equal((1, 12), browser.LoginsHeld);

        IdentityGateway.Answer challenge = await browser.StartLoginAsync();

        Assert.Equal(nonces[..3], challenge.Cookies.Where(Expired).Select(c => c.Name.ToString()));
        Assert.Contains(pending, browser.Jar.Keys);
        Assert.Equal((2, 10), browser.LoginsHeld);
    }

    [Fact]
    public async Task A_fetch_that_gets_401_expires_no_login()
    {
        // ADR-0008: no login starts on a 401, so there is no room to make for one.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1]);
        Browser browser = new(gateway, App1);
        await browser.StartLoginsAtOnceAsync(12);

        IdentityGateway.Answer answer = await browser.SendAsync("/", IdentityGateway.Fetch);

        Assert.Equal(401, answer.Status);
        Assert.Empty(answer.Cookies);
    }

    [Fact]
    public async Task A_challenge_over_the_bound_expires_no_cookie_but_login_state()
    {
        // The fallback login keeps the session, so a challenge over the bound carries every cookie the
        // gateway sets. They are the oldest in the jar, so a wider match would expire them first.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([Shell]);
        Browser browser = new(gateway, Shell);
        await browser.SignInAsync();
        browser.Jar[FakeCsrfTokens.CookieName] = "antiforgery";
        browser.Jar["theme"] = "dark";
        string[] others = [.. browser.Jar.Keys];
        Assert.Equal([CookieOptionsSetup.CookieName, FakeCsrfTokens.CookieName, "theme"], others);
        await browser.StartLoginsAtOnceAsync(12, FallbackLogin);

        IdentityGateway.Answer challenge = await browser.StartLoginAsync(FallbackLogin);

        Assert.Equal((10, 10), browser.LoginsHeld);
        Assert.All(challenge.Cookies, c => Assert.True(
            c.Name.StartsWith(Correlation, StringComparison.Ordinal) || c.Name.StartsWith(Nonce, StringComparison.Ordinal), c.Name.ToString()));
        Assert.Equal(others, browser.Jar.Keys.Take(3));
    }

    [Fact]
    public async Task A_sign_in_chain_completes_beside_nine_pending_logins_and_expires_none_of_them()
    {
        // Each hop is a login of its own, started after the one before it finished, so a chain holds one
        // place of the ten however many fragments it signs in.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([Shell]);
        Browser browser = new(gateway, Shell);
        await browser.StartLoginsAtOnceAsync(9);
        string[] pending = [.. browser.Jar.Keys];

        await browser.SignInAsync();

        SessionRecord record = (await gateway.Sessions.SingleAsync()).Record;
        Assert.Equal(FragmentSets.SignedIn, Held.StateOf(record, Orders));
        Assert.Equal(FragmentSets.SignedIn, Held.StateOf(record, Billing));
        Assert.Equal(pending, browser.Jar.Keys.Take(18));
    }

    [Fact]
    public async Task A_chain_whose_hop_was_expired_goes_on_and_leaves_that_fragment_loginRequired()
    {
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([Shell]);
        Browser browser = new(gateway, Shell);
        IdentityGateway.Answer signedIn = await browser.FinishLoginAsync(await browser.StartLoginAsync());
        IdentityGateway.Answer ordersHop = await browser.StartLoginAsync(signedIn.Location);
        for (int login = 0; login < 10; login++)
        {
            await browser.StartLoginAsync(FallbackLogin);
        }

        IdentityGateway.Answer refused = await browser.FinishLoginAsync(ordersHop);

        Assert.Equal((302, RuleIds.AuthCallback), (refused.Status, refused.Rule));
        Assert.StartsWith(BffFragments.ChainPath + "?", refused.Location, StringComparison.Ordinal);
        Assert.Equal("/", (await browser.FollowAsync(refused)).Location);
        SessionRecord record = (await gateway.Sessions.SingleAsync()).Record;
        Assert.Equal(FragmentSets.LoginRequired, Held.StateOf(record, Orders));
        Assert.Equal(FragmentSets.SignedIn, Held.StateOf(record, Billing));
    }

    [Fact]
    public async Task Under_a_form_post_profile_the_expiring_cookies_are_SameSite_None_as_the_login_state_is()
    {
        // contracts/http-contract.md -> Cookies: the login state is SameSite=None under a profile that
        // uses form_post (change request P2-6).
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1]);
        gateway.Profile.OnConfigure = (options, _, _) =>
            options.CorrelationCookie.SameSite = options.NonceCookie.SameSite = Microsoft.AspNetCore.Http.SameSiteMode.None;
        Browser browser = new(gateway, App1);
        await browser.StartLoginsAtOnceAsync(10);

        IdentityGateway.Answer challenge = await browser.StartLoginAsync();

        Assert.Equal(2, challenge.Cookies.Count(Expired));
        Assert.All(challenge.Cookies, cookie =>
        {
            Assert.Equal(Microsoft.Net.Http.Headers.SameSiteMode.None, cookie.SameSite);
            Assert.True(cookie.Secure);
        });
    }

    [Fact]
    public async Task A_login_state_name_no_cookie_can_have_does_not_stop_a_login()
    {
        // The framework refuses to write such a name back, which would answer 500 in place of the login.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1]);
        Browser browser = new(gateway, App1);
        browser.Jar[Correlation + "a(b"] = "N";
        await browser.StartLoginsAtOnceAsync(10);

        await browser.StartLoginAsync();

        Assert.Equal((11, 10), browser.LoginsHeld);
    }

    private static bool Expired(SetCookieHeaderValue cookie) => cookie.Expires is { } expires && expires <= DateTimeOffset.UtcNow;

    /// <summary>One browser on one app's host. Its jar is in the order the cookies are sent, oldest first.</summary>
    private sealed class Browser(IdentityGateway gateway, AppDefinition app)
    {
        public OrderedDictionary<string, string> Jar { get; private set; } = new(StringComparer.Ordinal);

        /// <summary>How many correlation cookies and how many nonce cookies the jar holds.</summary>
        public (int Correlation, int Nonce) LoginsHeld => (
            Jar.Keys.Count(name => name.StartsWith(Correlation, StringComparison.Ordinal)),
            Jar.Keys.Count(name => name.StartsWith(Nonce, StringComparison.Ordinal)));

        /// <summary>A navigation that starts a login, answered with the redirect to the provider.</summary>
        public async Task<IdentityGateway.Answer> StartLoginAsync(string start = "/")
        {
            IdentityGateway.Answer challenge = await SendAsync(start, IdentityGateway.Navigation);
            Assert.Equal(302, challenge.Status);
            Assert.StartsWith(gateway.Idp.AuthorizeEndpoint + "?", challenge.Location, StringComparison.Ordinal);
            return challenge;
        }

        /// <summary>
        /// Starts logins that none of the others' answers had reached the browser before, as tabs opened
        /// at the same moment do: the one way a jar passes the bound.
        /// </summary>
        public async Task StartLoginsAtOnceAsync(int count, string start = "/")
        {
            OrderedDictionary<string, string> sent = new(Jar, StringComparer.Ordinal);
            for (int login = 0; login < count; login++)
            {
                IdentityGateway.Answer challenge = await gateway.SendAsync(app, start, sent, headers: IdentityGateway.Navigation);
                Assert.Equal(302, challenge.Status);
                Take(challenge);
            }
        }

        /// <summary>The provider's leg of a started login, then the callback with whatever the jar holds by then.</summary>
        public async Task<IdentityGateway.Answer> FinishLoginAsync(IdentityGateway.Answer challenge)
        {
            using FragmentBrowser provider = new(gateway, app);
            Uri callback = await provider.AuthorizeAsync(new Uri(challenge.Location));
            return await SendAsync(callback.PathAndQuery);
        }

        /// <summary>A whole login from <c>/</c>, through every step of the shell's chain, ending at <c>/</c>.</summary>
        public async Task SignInAsync()
        {
            IdentityGateway.Answer end = await FollowAsync(await FinishLoginAsync(await StartLoginAsync()));
            Assert.Equal((302, "/"), (end.Status, end.Location));
        }

        /// <summary>Follows a chain's steps from <paramref name="answer"/> to the first redirect that is not one.</summary>
        public async Task<IdentityGateway.Answer> FollowAsync(IdentityGateway.Answer answer)
        {
            for (int step = 0; answer.Location.StartsWith(BffFragments.ChainPath + "?", StringComparison.Ordinal); step++)
            {
                Assert.True(step < 10, "The sign-in chain did not end within 10 steps.");
                answer = await SendAsync(answer.Location, FragmentBrowser.CrossSiteNavigation);
                if (answer.Location.StartsWith(gateway.Idp.AuthorizeEndpoint + "?", StringComparison.Ordinal))
                {
                    answer = await FinishLoginAsync(answer);
                }
            }

            return answer;
        }

        /// <summary>Replaces the jar with the cookies <paramref name="order"/> picks from it, in its order.</summary>
        public void Reorder(Func<IReadOnlyList<KeyValuePair<string, string>>, IEnumerable<KeyValuePair<string, string>>> order) =>
            Jar = new(order([.. Jar]), StringComparer.Ordinal);

        public async Task<IdentityGateway.Answer> SendAsync(string pathAndQuery, IReadOnlyDictionary<string, string>? headers = null)
        {
            IdentityGateway.Answer answer = await gateway.SendAsync(app, pathAndQuery, Jar, headers: headers);
            Take(answer);
            return answer;
        }

        /// <summary>
        /// Takes the answer's cookies as a browser does: one named <c>__Host-</c> without Secure, with a
        /// path other than <c>/</c> or with a Domain is ignored, and an expired one is dropped.
        /// </summary>
        public void Take(IdentityGateway.Answer answer)
        {
            foreach (SetCookieHeaderValue cookie in answer.Cookies)
            {
                string name = cookie.Name.ToString();
                if (name.StartsWith("__Host-", StringComparison.Ordinal)
                    && (!cookie.Secure || cookie.Path != "/" || cookie.Domain.HasValue))
                {
                    continue;
                }

                if (Expired(cookie))
                {
                    Jar.Remove(name);
                }
                else
                {
                    Jar[name] = cookie.Value.ToString();
                }
            }
        }
    }
}
