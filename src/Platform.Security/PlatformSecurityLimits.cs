using Microsoft.AspNetCore.Server.Kestrel.Core;

namespace Platform.Security;

/// <summary>
/// The request limits and HTTP/1.1 timeouts Kestrel enforces for the gateway, and its response
/// header. Kestrel refuses past the limits itself, with 431 and no body for the header limits
/// (<c>contracts/http-contract.md</c> -> Errors; N-20), and answers 408 to a request whose headers
/// do not arrive within the header deadline.
///
/// The limits and both timeouts are Kestrel's own defaults, set explicitly so that a framework
/// upgrade that moved a default does not move the gateway's limits with it. The keep-alive interval
/// has a second reason: it must stay above the load balancer's idle timeout (see
/// <see cref="KeepAliveTimeoutSeconds"/>). Nothing compares them with Kestrel's defaults:
/// <c>AddPlatformSecurity_applies_the_limits_to_kestrel</c> proves they are applied, not that they
/// still equal the framework's.
///
/// Kestrel's own <c>Server: Kestrel</c> header is turned off, so no response the gateway or Kestrel
/// generates names a server product, Kestrel's refusals before any middleware included (#1578,
/// candidate 9). A <c>Server</c> header an upstream supplies is not removed here.
/// https://learn.microsoft.com/aspnet/core/fundamentals/servers/kestrel/options#limits
///
/// The ALB in front allows more (64 KB of headers), so these are the binding limits. A session id
/// in one cookie, the fetch-metadata headers and the login-state cookies are well inside them. What
/// keeps the login-state cookies there is the bound of ten unfinished logins on a host (#1997;
/// <c>AuthenticationEvents.LoginsInFlight</c> in <c>Platform.Identity</c>): 20 cookies and about
/// 4 KB, which logins started at nearly the same moment can briefly exceed.
/// </summary>
public static class PlatformSecurityLimits
{
    /// <summary>Request line and headers together, in bytes. Kestrel's default.</summary>
    public const int MaxRequestHeadersTotalSize = 32 * 1024;

    /// <summary>Kestrel's default.</summary>
    public const int MaxRequestHeaderCount = 100;

    /// <summary>The request line alone, in bytes. Kestrel's default.</summary>
    public const int MaxRequestLineSize = 8 * 1024;

    /// <summary>A request body, in bytes: about 28.6 MB. Kestrel's default.</summary>
    public const long MaxRequestBodySize = 30_000_000;

    /// <summary>
    /// How long a client has to send the request line and headers, in seconds, before Kestrel
    /// answers 408 and closes the connection. Kestrel's default: an incomplete request to the built
    /// gateway was answered 408 after 31.96 seconds on 2026-11-27 (#1578), the deadline plus
    /// Kestrel's heartbeat.
    /// </summary>
    public const int RequestHeadersTimeoutSeconds = 30;

    /// <summary>
    /// How long Kestrel keeps an idle connection open between requests, in seconds. Kestrel's
    /// default, pinned because it is above the reference load balancer's default 60-second idle
    /// timeout, so the gateway never closes an idle connection the load balancer is about to reuse;
    /// the load balancer closes first.
    /// </summary>
    public const int KeepAliveTimeoutSeconds = 130;

    internal static void Apply(KestrelServerOptions options)
    {
        options.Limits.MaxRequestHeadersTotalSize = MaxRequestHeadersTotalSize;
        options.Limits.MaxRequestHeaderCount = MaxRequestHeaderCount;
        options.Limits.MaxRequestLineSize = MaxRequestLineSize;
        options.Limits.MaxRequestBodySize = MaxRequestBodySize;
        options.Limits.RequestHeadersTimeout = TimeSpan.FromSeconds(RequestHeadersTimeoutSeconds);
        options.Limits.KeepAliveTimeout = TimeSpan.FromSeconds(KeepAliveTimeoutSeconds);
        options.AddServerHeader = false;
    }
}
