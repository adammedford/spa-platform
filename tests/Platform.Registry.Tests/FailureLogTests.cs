using System.Net;
using System.Text;
using Amazon.Runtime;
using Amazon.S3;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Registry.Tests;

/// <summary>
/// #1759, sanitised failure logs: the five sites that logged a raw exception message (the registry
/// object's read, its body's read and the preload in <see cref="RegistrySource"/>; the options binding
/// and the poll in <see cref="RegistryPoller"/>) log one bounded <c>{Failure}</c> token instead
/// (#1586 Q1, Q4 to Q6; #1598 Q4; #1605 C17). Each exception below carries canaries in its message,
/// its inner exception's message and its error code where it has one: a bucket name, an endpoint, a
/// parameter ARN, a raw service payload and a malformed configuration value. None may reach a line.
/// </summary>
public sealed class FailureLogTests
{
    private const string Key = "registry/registry.json";
    private const string App1Ref = "ssm:/spa-platform/poc/apps/app1/client-secret:1";
    private const string App1ReportsRef = "ssm:/spa-platform/poc/apps/app1/fragments/reports/client-secret:1";

    private const string Bucket = "canary-bucket-7c1e";
    private const string Endpoint = "https://canary-endpoint-41d2.example.internal";
    private const string ParameterArn = "arn:aws:ssm:eu-west-2:123456789012:parameter/canary-arn-93bb";
    private const string Payload = "<Error><Code>AccessDenied</Code><Message>canary-payload-5a0f</Message></Error>";
    private const string ConfigValue = "canary-config-value-e61c";

    private static readonly string[] Canaries = [Bucket, Endpoint, ParameterArn, "canary-payload-5a0f", ConfigValue];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly CapturedLog logs = new();

    public static TheoryData<string, string> ReadFailures => new()
    {
        { "refusal with an inner service exception", "ObjectReadRefusedException/AmazonS3Exception:AccessDenied:403" },
        { "refusal with no inner exception", "ObjectReadRefusedException" },
        { "service exception with an error code", "AmazonS3Exception:SlowDown:503" },
        { "service exception with no error code", "AmazonS3Exception:unknown:500" },
        { "service exception whose error code is a payload", "AmazonS3Exception:unknown:400" },
        { "service exception whose error code is short markup", "AmazonS3Exception:unknown:400" },
        { "transport failure", "HttpRequestException:ConnectionError" },
        { "transport failure with a status", "HttpRequestException:Unknown:502" },
        { "other with an inner exception", "AmazonClientException/IOException" },
        { "other with no inner exception", "InvalidDataException" },
    };

    /// <summary>
    /// The registry object's read, one token kind per row. Mutation: log <c>ex.Message</c> beside the
    /// token at this site, and every row fails on its canaries.
    /// </summary>
    [Theory]
    [MemberData(nameof(ReadFailures))]
    public async Task The_registry_object_read_logs_only_the_failure_token(string kind, string token)
    {
        RegistrySource source = Source(ScriptedObjectStore.Throwing(Failure(kind)), new FakeClientSecretSource());

        Assert.Equal(RefreshOutcome.Failed, await source.RefreshAsync(Ct));

        Assert.Equal(token, LoggedFailure());
        AssertNoCanary();
    }

    /// <summary>The body's read. Mutation: log <c>ex.Message</c> at this site, and the canaries appear.</summary>
    [Fact]
    public async Task The_body_read_logs_only_the_failure_token()
    {
        ScriptedStream body = new(stall: null, Failure("transport failure"));
        RegistrySource source = Source(ScriptedObjectStore.WithBody(body), new FakeClientSecretSource());

        Assert.Equal(RefreshOutcome.Failed, await source.RefreshAsync(Ct));

        Assert.Equal("HttpRequestException:ConnectionError", LoggedFailure());
        AssertNoCanary();
    }

    /// <summary>The preload, the secret source itself failing. Mutation: log <c>ex.Message</c> here.</summary>
    [Fact]
    public async Task The_preload_logs_only_the_failure_token()
    {
        RecordingObjectStore store = new(new InMemoryObjectStore());
        await Put(store.Inner, Examples.Text("registry.example.json"));
        RegistrySource source = Source(store, new ScriptedSecretSource(stall: null, Failure("other with an inner exception")));

        Assert.Equal(RefreshOutcome.Failed, await source.RefreshAsync(Ct));

        Assert.Equal("AmazonClientException/IOException", LoggedFailure());
        AssertNoCanary();
    }

    /// <summary>
    /// The options binding. ADR-0042 refuses a malformed <c>Registry:PollSeconds</c> in
    /// <c>AddPlatformRegistry</c>, so this site is reached by a poller built over the binder directly.
    /// The binder's own exception wraps the type converter's <see cref="ArgumentException"/>, itself over
    /// a <see cref="FormatException"/>, and both messages carry the value; the token names only the
    /// first inner type (seen on Microsoft.Extensions.Configuration.Binder 10). Mutation: log
    /// <c>ex.Message</c> or the inner message here, and the configuration canary appears.
    /// </summary>
    [Fact]
    public async Task The_options_binding_logs_only_the_failure_token()
    {
        ServiceCollection services = new();
        services.AddLogging(logging => logging.AddProvider(logs.Provider));
        IConfiguration configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Registry:Bucket"] = Bucket,
            ["Registry:Key"] = Key,
            ["Registry:PollSeconds"] = ConfigValue,
        }).Build();
        services.AddOptions<RegistrySourceOptions>().Bind(configuration.GetSection("Registry"));
        await using ServiceProvider provider = services.BuildServiceProvider();
        using RegistryPoller poller = new(
            provider, provider.GetRequiredService<IOptions<RegistrySourceOptions>>(), TestClock.New(),
            provider.GetRequiredService<ILogger<RegistryPoller>>());

        await poller.StartAsync(Ct);
        await poller.ExecuteTask!.WaitAsync(TimeSpan.FromSeconds(10), Ct);

        Assert.Equal("InvalidOperationException/ArgumentException", LoggedFailure());
        AssertNoCanary();
    }

    /// <summary>
    /// The poll: what reaches the poller is building the source, such as an SDK client with no region.
    /// Mutation: log <c>ex.Message</c> here, and the endpoint canary appears.
    /// </summary>
    [Fact]
    public async Task The_poll_logs_only_the_failure_token()
    {
        HostApplicationBuilder builder = Host.CreateEmptyApplicationBuilder(new HostApplicationBuilderSettings());
        builder.Services.AddLogging(logging => logging.AddProvider(logs.Provider));
        builder.Configuration.AddJsonWithoutFileProvider(Examples.PathOf("platform-config.example.json"));
        FakeTimeProvider clock = TestClock.New();
        builder.Services.AddSingleton<TimeProvider>(clock);
        builder.Services.AddSingleton<IObjectStore>(_ => throw Failure("service exception with no error code"));
        builder.Services.AddSingleton<IClientSecretSource>(new FakeClientSecretSource { [App1Ref] = "s3cret", [App1ReportsRef] = "s3cret-reports" });
        builder.AddPlatformRegistry();

        using IHost host = builder.Build();
        await host.StartAsync(Ct);
        DateTime until = DateTime.UtcNow.AddSeconds(10);
        while (!logs.Lines.Any(line => line.Category == typeof(RegistryPoller).FullName && line.Level == LogLevel.Error))
        {
            Assert.True(DateTime.UtcNow < until, "the poller logged no failure within 10 seconds");
            await Task.Delay(TimeSpan.FromMilliseconds(10), Ct);
        }

        await host.StopAsync(Ct);

        Assert.Equal("AmazonS3Exception:unknown:500", LoggedFailure());
        AssertNoCanary();
    }

    private RegistrySource Source(IObjectStore store, IClientSecretSource secrets) =>
        new(store, secrets, Examples.Policy(), new LiveRegistry(logs.CreateLogger<LiveRegistry>()), Key,
            logs.CreateLogger<RegistrySource>());

    /// <summary>Each exception carries every canary it could plausibly carry in the field it has.</summary>
    private static Exception Failure(string kind) => kind switch
    {
        "refusal with an inner service exception" => new ObjectReadRefusedException(Key,
            new AmazonS3Exception($"Access Denied to {Bucket} at {Endpoint}: {Payload}") { ErrorCode = "AccessDenied", StatusCode = HttpStatusCode.Forbidden }),
        "refusal with no inner exception" => new ObjectReadRefusedException(Key, innerException: null),
        "service exception with an error code" => new AmazonS3Exception($"Please reduce your request rate on {Bucket}: {Payload}")
        {
            ErrorCode = "SlowDown",
            StatusCode = HttpStatusCode.ServiceUnavailable,
        },
        "service exception with no error code" => new AmazonS3Exception($"{Endpoint} answered {Payload}") { StatusCode = HttpStatusCode.InternalServerError },
        "service exception whose error code is a payload" => new AmazonS3Exception($"{Endpoint} answered")
        {
            ErrorCode = Payload,
            StatusCode = HttpStatusCode.BadRequest,
        },
        "service exception whose error code is short markup" => new AmazonS3Exception($"{Endpoint} answered")
        {
            ErrorCode = "<b>canary-payload-5a0f</b>",
            StatusCode = HttpStatusCode.BadRequest,
        },
        "transport failure" => new HttpRequestException(HttpRequestError.ConnectionError, $"Connection refused ({Endpoint})"),
        "transport failure with a status" => new HttpRequestException(HttpRequestError.Unknown, $"{Endpoint} answered 502", null, HttpStatusCode.BadGateway),
        "other with an inner exception" => new AmazonClientException($"Unable to read {ParameterArn}", new IOException($"{Endpoint} reset {Bucket}")),
        "other with no inner exception" => new InvalidDataException($"{Bucket}/{ParameterArn} {Payload}"),
        _ => throw new ArgumentOutOfRangeException(nameof(kind), kind, "no such failure kind"),
    };

    private string? LoggedFailure()
    {
        CapturedLine line = Assert.Single(logs.Lines, line => line.State.Any(pair => pair.Key == "Failure"));
        return line.State.Single(pair => pair.Key == "Failure").Value?.ToString();
    }

    private void AssertNoCanary()
    {
        Assert.NotEmpty(logs.Lines);
        foreach (CapturedLine line in logs.Lines)
        {
            foreach (string canary in Canaries)
            {
                Assert.DoesNotContain(canary, line.Text, StringComparison.Ordinal);
            }
        }
    }

    private static async Task Put(IObjectStore store, string document)
    {
        using MemoryStream body = new(Encoding.UTF8.GetBytes(document));
        Assert.True(await store.PutAsync(Key, body, null, Ct));
    }
}
