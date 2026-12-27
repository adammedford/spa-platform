using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Platform.Abstractions;

namespace Platform.Identity;

/// <summary>
/// A challenge whose provider's discovery document cannot be fetched (#908, #543's held row). Discovery is
/// read on the first challenge, not at start-up (<see cref="IssuerDirectory"/>), and the handler's challenge
/// reads it before it writes anything
/// (OpenIdConnectHandler.HandleChallengeAsyncInternal:
/// https://github.com/dotnet/aspnetcore/blob/v10.0.0/src/Security/Authentication/OpenIdConnect/src/OpenIdConnectHandler.cs);
/// left alone, the identity model's <c>InvalidOperationException</c> (IDX20803) leaves the challenge and
/// the server answers <c>500</c> with no body.
///
/// Read here first instead, through the options' own manager, so the handler's read that follows is the
/// cached document. When it cannot be read, a navigation is answered <c>503</c> with the static failure
/// page, whose link tries again, and anything else with the <c>401</c> problem a fetch always gets, since a
/// fetch's answer never depended on the provider (ADR-0008). Neither carries a rule id: nothing the
/// request sent was refused. The identity model keeps no failed read: with no document yet, its manager
/// fetches again on every call and throws IDX20803 around the fetch's exception each time it fails
/// (ConfigurationManager.GetConfigurationAsync:
/// https://github.com/AzureAD/azure-activedirectory-identitymodel-extensions-for-dotnet/blob/8.19.2/src/Microsoft.IdentityModel.Protocols/Configuration/ConfigurationManager.cs),
/// so the next challenge asks the provider again and logins resume when it answers.
///
/// One Warning per request names the issuer and the type of the exception that caused the failure, under
/// this type's category, which the telemetry floor keeps (the framework handler's is floored to None). The
/// exception is not attached and its message not written: the message holds the discovery URL (N-16).
///
/// A refresh needs the document too, on an instance that has served no challenge yet, and reads it here
/// through the other overload, which answers and logs nothing: the outage is the token source's to report
/// (#1974, <see cref="AccessTokenSource"/>). A logout reads it through that overload too, inside its own bound
/// (<see cref="SessionEnd"/>), and is answered and logged here (#1976, <see cref="EndLogoutAsync"/>).
/// </summary>
internal static partial class ProviderDiscovery
{
    /// <summary>
    /// Reads the discovery document the challenge needs. True when the challenge may go on; false when this
    /// request has been answered for an unreadable document, or ended by the browser and left unanswered.
    /// </summary>
    public static async Task<bool> ReadAsync(HttpContext context, OpenIdConnectOptions options)
    {
        if (options.Configuration is not null || options.ConfigurationManager is not { } manager)
        {
            return true;
        }

        try
        {
            OpenIdConnectConfiguration _ = await manager.GetConfigurationAsync(context.RequestAborted);
            return true;
        }
        catch (InvalidOperationException e)
        {
            if (context.RequestAborted.IsCancellationRequested)
            {
                // The read ended because the browser went: no outage to report and nobody to answer.
                return false;
            }

            Log(context, e);
            await AnswerAsync(context);
            return false;
        }
    }

    /// <summary>
    /// Reads the discovery document a refresh or a logout needs, for at most <paramref name="deadline"/>. False when it
    /// could not be read in that time, whatever the cause; the caller reports it, since the exception's
    /// message holds the discovery URL (N-16).
    ///
    /// The wait is bounded here and not by the token handed to the manager, which does not pass a caller's
    /// token on to a fetch every caller shares: the fetch is of two documents, discovery and then the keys,
    /// each bounded by the backchannel's own timeout only (ConfigurationManager.GetConfigurationAsync and
    /// OpenIdConnectConfigurationRetriever.GetAsync, 8.19.2:
    /// https://github.com/AzureAD/azure-activedirectory-identitymodel-extensions-for-dotnet/blob/8.19.2/src/Microsoft.IdentityModel.Protocols.OpenIdConnect/Configuration/OpenIdConnectConfigurationRetriever.cs).
    /// </summary>
    public static async Task<bool> ReadAsync(OpenIdConnectOptions options, CancellationToken deadline)
    {
        if (options.ConfigurationManager is not { } manager)
        {
            // Nothing to read with is a fault in the options, which the library reports as itself.
            return true;
        }

        try
        {
            OpenIdConnectConfiguration _ = await manager.GetConfigurationAsync(deadline).WaitAsync(deadline);
            return true;
        }
        catch (InvalidOperationException)
        {
            return false;
        }
        catch (OperationCanceledException)
        {
            // The deadline, waiting for this read or behind another session's.
            return false;
        }
    }

    /// <summary>
    /// Ends a logout that cannot be handed to the provider: <c>503</c> with the static failure page, and
    /// not a redirect to <c>/</c>, which would read as a complete sign-out while the provider's own session
    /// may still be live (contracts/http-contract.md -> Fragments -> "Logout"). The caller has cleared the
    /// cookies. One Warning names the issuer, since a logout with no session leaves no other line.
    /// </summary>
    public static Task EndLogoutAsync(HttpContext context)
    {
        LogoutUnreadable(Logger(context), Issuer(context));
        return WritePageAsync(context);
    }

    /// <summary>
    /// Ends a logout the same way when the document was read and names no <c>end_session_endpoint</c> for a
    /// profile that needs one: it is not usable for the provider's logout (contracts/http-contract.md ->
    /// <c>POST /bff/logout</c>, #1975). Its Warning says which of the two it was, since the provider is up
    /// and its configuration is at fault (contracts/identity-provider-contract.md -> "The issuer").
    /// </summary>
    public static Task EndLogoutWithNoEndpointAsync(HttpContext context)
    {
        LogoutEndpointMissing(Logger(context), Issuer(context));
        return WritePageAsync(context);
    }

    private static Task AnswerAsync(HttpContext context) =>
        AuthenticationEvents.IsNavigation(context.Request)
            ? WritePageAsync(context)
            : Problems.WriteAsync(context, Problems.Unauthenticated);

    private static Task WritePageAsync(HttpContext context)
    {
        HttpResponse response = context.Response;
        response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        response.ContentType = "text/html; charset=utf-8";
        response.Headers.CacheControl = "no-store";
        return response.WriteAsync(AuthenticationEvents.FailurePage, context.RequestAborted);
    }

    private static void Log(HttpContext context, InvalidOperationException failure)
    {
        // The identity model wraps the cause twice: its manager's IDX20803 around its retriever's IOException,
        // which wraps what the HTTP client threw (refused, timed out) or, for an answer that was not 200,
        // stands alone (IDX20804 wraps the client's exception, IDX20807 is the non-200 answer's own:
        // HttpDocumentRetriever.GetDocumentAsync,
        // https://github.com/AzureAD/azure-activedirectory-identitymodel-extensions-for-dotnet/blob/8.19.2/src/Microsoft.IdentityModel.Protocols/Configuration/HttpDocumentRetriever.cs).
        // The type logged is the innermost of those two levels that exists.
        Exception cause = failure.InnerException?.InnerException ?? failure.InnerException ?? failure;
        Unreadable(Logger(context), Issuer(context), cause.GetType().Name);
    }

    private static ILogger Logger(HttpContext context) =>
        context.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(ProviderDiscovery).FullName!);

    private static string Issuer(HttpContext context) => context.Features.Get<IAppFeature>()?.App.OAuth.Issuer ?? "(none)";

    [LoggerMessage(Level = LogLevel.Warning,
        Message = "The discovery document of issuer {Issuer} could not be read ({ExceptionType}). The challenge is answered "
            + "503 for a navigation and 401 for anything else, and no login starts.")]
    private static partial void Unreadable(ILogger logger, string issuer, string exceptionType);

    [LoggerMessage(Level = LogLevel.Warning,
        Message = "The discovery document of issuer {Issuer} could not be read for a logout. The cookies are cleared and the "
            + "logout is answered 503; the provider's own session may still be live.")]
    private static partial void LogoutUnreadable(ILogger logger, string issuer);

    [LoggerMessage(Level = LogLevel.Warning,
        Message = "The discovery document of issuer {Issuer} names no end_session_endpoint. The cookies are cleared and the "
            + "logout is answered 503; the provider's own session may still be live.")]
    private static partial void LogoutEndpointMissing(ILogger logger, string issuer);
}
