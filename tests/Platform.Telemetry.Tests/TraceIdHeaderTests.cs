using System.Diagnostics;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Platform.Abstractions;

namespace Platform.Telemetry.Tests;

/// <summary>
/// The telemetry stage's half of F-57 (contracts/http-contract.md -> "Response headers"; #1773): every
/// response carries one <c>X-Trace-Id</c>, and it is the <c>trace_id</c> its request line carries. The
/// composed gateway's responses are F-57's own test.
/// </summary>
public sealed class TraceIdHeaderTests
{
    private const string Header = "X-Trace-Id";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// The host's one request line. The stage writes it after the pipeline returns, so a response whose
    /// body was already sent can reach the client before its line.
    /// </summary>
    private static async Task<JsonElement> RequestLineAsync(TelemetryHost host)
    {
        static bool IsRequest(JsonElement line) => line.GetProperty("msg").GetString() == "request";
        for (int attempt = 0; attempt < 250 && !host.Log.Json.Any(IsRequest); attempt++)
        {
            await Task.Delay(20, Ct);
        }

        return Assert.Single(host.Log.Json, IsRequest);
    }

    private static async Task<(HttpResponseMessage Response, string Body)> GetAsync(TelemetryHost host)
    {
        using HttpClientHandler handler = new() { AllowAutoRedirect = false, CheckCertificateRevocationList = true };
        using HttpClient client = new(handler);
        HttpResponseMessage response = await client.GetAsync(new Uri(host.BaseAddress, "/index.html"), Ct);
        return (response, await response.Content.ReadAsStringAsync(Ct));
    }

    private static async Task AssertCarriesItsLinesTraceIdAsync(TelemetryHost host, HttpResponseMessage response)
    {
        string header = Assert.Single(response.Headers.GetValues(Header));
        Assert.Matches("^[0-9a-f]{32}$", header);
        Assert.Equal((await RequestLineAsync(host)).GetProperty("trace_id").GetString(), header);
    }

    private static RequestDelegate Answer(string kind) => kind switch
    {
        "ok" => context => context.Response.WriteAsync("ok", context.RequestAborted),
        "empty" => _ => Task.CompletedTask,
        "problem" => context => Problems.WriteAsync(context, "not_found"),
        "redirect" => context =>
        {
            context.Response.Redirect("/");
            return Task.CompletedTask;
        },
        "html" => context =>
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            context.Response.ContentType = "text/html; charset=utf-8";
            return context.Response.WriteAsync("<!doctype html><title>Sign-in failed</title>", context.RequestAborted);
        },
        _ => throw new ArgumentOutOfRangeException(nameof(kind), kind, "No such answer."),
    };

    // Mutation: not registering the response-starting callback in RequestTelemetry.InvokeAsync turns every row red.
    [Theory]
    [InlineData("ok", HttpStatusCode.OK)]
    [InlineData("empty", HttpStatusCode.OK)]
    [InlineData("problem", HttpStatusCode.NotFound)]
    [InlineData("redirect", HttpStatusCode.Redirect)]
    [InlineData("html", HttpStatusCode.BadRequest)]
    public async Task Every_response_carries_the_trace_id_of_its_request_line(string kind, HttpStatusCode status)
    {
        await using TelemetryHost host = await TelemetryHost.StartAsync(Ct, terminal: Answer(kind));

        (HttpResponseMessage response, string body) = await GetAsync(host);

        using (response)
        {
            Assert.Equal(status, response.StatusCode);
            await AssertCarriesItsLinesTraceIdAsync(host, response);
        }

        if (kind == "problem")
        {
            // The id goes in the header and never in the body (GLOSSARY.md -> Problem body, #1588 Q1).
            using JsonDocument problem = JsonDocument.Parse(body);
            Assert.Equal(["code", "status"], problem.RootElement.EnumerateObject().Select(member => member.Name).Order(StringComparer.Ordinal));
        }
    }

    // Mutation: setting the header before calling the rest of the pipeline, not as the response starts, turns this red.
    [Fact]
    public async Task A_trace_id_a_terminal_copied_from_an_upstream_is_replaced()
    {
        await using TelemetryHost host = await TelemetryHost.StartAsync(Ct, terminal: context =>
        {
            context.Response.Headers[Header] = new(["00000000000000000000000000000bad", "another"]);
            return context.Response.WriteAsync("ok", context.RequestAborted);
        });

        (HttpResponseMessage response, _) = await GetAsync(host);

        using (response)
        {
            await AssertCarriesItsLinesTraceIdAsync(host, response);
        }
    }

    // Mutation: dropping the fallback to IHttpActivityFeature turns this red.
    [Fact]
    public async Task A_response_started_after_the_current_activity_was_cleared_still_carries_the_requests_trace_id()
    {
        bool cleared = false;
        await using TelemetryHost host = await TelemetryHost.StartAsync(Ct, terminal: async context =>
        {
            Activity.Current = null;

            // Starts the response in the flow the activity was cleared in, which is what the callback sees.
            await context.Response.StartAsync(context.RequestAborted);
            cleared = Activity.Current is null;
        });

        (HttpResponseMessage response, _) = await GetAsync(host);

        using (response)
        {
            await AssertCarriesItsLinesTraceIdAsync(host, response);
        }

        Assert.True(cleared);
    }

    // Mutation: writing an all-zero id when there is no activity turns this red.
    [Fact]
    public async Task A_request_with_no_activity_is_answered_unchanged_and_without_the_header()
    {
        // Any listener in the test process makes the host start an activity, so its absence is made here,
        // ahead of the stage.
        await using TelemetryHost host = await TelemetryHost.StartAsync(Ct,
            outermost: web => web.Use(async (context, next) =>
            {
                Activity.Current = null;
                context.Features.Set<IHttpActivityFeature>(null);
                await next(context);
            }),
            terminal: Answer("ok"));

        (HttpResponseMessage response, string body) = await GetAsync(host);

        using (response)
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("ok", body);
            Assert.False(response.Headers.Contains(Header));
        }

        Assert.False((await RequestLineAsync(host)).TryGetProperty("trace_id", out _));
    }
}
