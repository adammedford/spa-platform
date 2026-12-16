using System.Globalization;
using Amazon.Runtime;
using Platform.Abstractions;

namespace Platform.Registry;

/// <summary>
/// The bounded failure token the registry's failure lines log as <c>{Failure}</c>, in place of an
/// exception's message (#1759; decided on #1586 Q1 and Q4 to Q6, #1598 Q4, and #1605 C17).
///
/// <b>It never reads a message</b>, an inner message, a parameter or bucket name, a URL or a
/// configuration value: an SDK message can carry the bucket, the endpoint, a parameter ARN or the
/// service's raw payload, and a binder's carries the value it could not convert, none of which a log
/// line may hold (test N-16, <c>contracts/telemetry.md</c> -> Never logged). What it emits is drawn
/// from types, enums, numbers and the service's error code:
///
/// <list type="bullet">
/// <item><c>deadline_exceeded</c>, when the caller's own deadline fired and its outer token did not;</item>
/// <item>for <see cref="ObjectReadRefusedException"/>, its type, then <c>/</c> and the inner
/// exception's token when there is one;</item>
/// <item>for <see cref="AmazonServiceException"/>, <c>{TypeName}:{ErrorCode}:{StatusCode}</c>, with
/// <c>unknown</c> for an error code that is empty or is not a code;</item>
/// <item>for <see cref="HttpRequestException"/>, <c>{TypeName}:{HttpRequestError}</c>, then the numeric
/// status when one is set;</item>
/// <item>for anything else, its type's name, then <c>/</c> and the inner exception's type name when
/// there is one.</item>
/// </list>
///
/// One classifier for the registry's <c>{Failure}</c> lines, the poller's and the source's, so the same
/// failure logs the same token wherever it is met.
/// </summary>
internal static class RegistryFailure
{
    /// <summary>The token for a read the caller's own deadline ended.</summary>
    public const string DeadlineExceeded = "deadline_exceeded";

    // S3 and Parameter Store error codes are short identifiers (AccessDenied, SlowDown,
    // ParameterVersionNotFound). One that is not is a payload the SDK failed to parse, so it is not
    // emitted (decided by implementer, #1759).
    private const int MaxErrorCodeLength = 64;

    /// <summary>The token for <paramref name="exception"/>.</summary>
    /// <param name="exception">What ended the operation.</param>
    /// <param name="outer">The caller's token: the poll's stopping token.</param>
    /// <param name="deadline">The operation's own deadline, linked over <paramref name="outer"/>.</param>
    public static string Describe(Exception exception, CancellationToken outer = default, CancellationToken deadline = default)
    {
        ArgumentNullException.ThrowIfNull(exception);

        if (exception is OperationCanceledException && deadline.IsCancellationRequested && !outer.IsCancellationRequested)
        {
            return DeadlineExceeded;
        }

        return exception switch
        {
            ObjectReadRefusedException { InnerException: { } inner } => nameof(ObjectReadRefusedException) + "/" + Token(inner),
            ObjectReadRefusedException => nameof(ObjectReadRefusedException),
            AmazonServiceException or HttpRequestException => Token(exception),
            { InnerException: { } inner } => exception.GetType().Name + "/" + inner.GetType().Name,
            _ => exception.GetType().Name,
        };
    }

    private static string Token(Exception exception) => exception switch
    {
        AmazonServiceException service => string.Create(CultureInfo.InvariantCulture,
            $"{service.GetType().Name}:{Code(service.ErrorCode)}:{(int)service.StatusCode}"),
        HttpRequestException { StatusCode: { } status } http => string.Create(CultureInfo.InvariantCulture,
            $"{http.GetType().Name}:{http.HttpRequestError}:{(int)status}"),
        HttpRequestException http => string.Create(CultureInfo.InvariantCulture, $"{http.GetType().Name}:{http.HttpRequestError}"),
        _ => exception.GetType().Name,
    };

    private static string Code(string? errorCode) =>
        !string.IsNullOrEmpty(errorCode)
        && errorCode.Length <= MaxErrorCodeLength
        && errorCode.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '-')
            ? errorCode
            : "unknown";
}
