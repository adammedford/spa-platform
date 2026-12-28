using System.Diagnostics;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using OpenTelemetry;
using OpenTelemetry.Context.Propagation;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;
using Platform.Abstractions;

namespace Platform.Telemetry;

/// <summary>
/// Workstream 6's entry points: <see cref="AddPlatformTelemetry"/> first in the service table and
/// <see cref="UsePlatformTelemetry"/> first in the middleware table of <c>contracts/pipeline.md</c>.
/// Task 6.4.
/// </summary>
public static class PlatformTelemetryExtensions
{
    /// <summary>
    /// JSON log lines on stdout with the never-logged list held (contracts/telemetry.md), and
    /// OpenTelemetry traces and metrics. Phase 1 exports the log stream only: the OTLP exporter is
    /// switched on by <c>OTEL_EXPORTER_OTLP_ENDPOINT</c>, which Phase 1 leaves unset.
    /// </summary>
    public static IHostApplicationBuilder AddPlatformTelemetry(this IHostApplicationBuilder builder)
    {
        ArgumentNullException.ThrowIfNull(builder);

        // stdout is the one log stream (contracts/telemetry.md -> What Phase 1 exports). The default
        // set also has the debug and EventSource providers, which would carry every line past the
        // formatter that holds the never-logged list.
        builder.Logging.ClearProviders();
        builder.Logging.AddConsole(options => options.FormatterName = PlatformJsonFormatter.FormatterName);
        builder.Logging.AddConsoleFormatter<PlatformJsonFormatter, Microsoft.Extensions.Logging.Console.ConsoleFormatterOptions>();

        foreach ((string category, LogLevel floor) in LogFloors.All)
        {
            builder.Logging.AddFilter(category, floor);
        }

        builder.Services.AddSingleton<RequestTelemetry>();
        PropagateTraceContextOnly(builder.Services);

        // Only when the host registered none, so a test host can be given a build of its own (ADR-0047; F-54).
        builder.Services.TryAddSingleton(GatewayBuild.Current);

        string? otlp = builder.Configuration["OTEL_EXPORTER_OTLP_ENDPOINT"];
        string? cell = builder.Configuration["Platform:Cell"];

        builder.Services.AddOpenTelemetry()
            .ConfigureResource(resource =>
            {
                resource.AddService("spa-gateway");
                if (cell is not null)
                {
                    resource.AddAttributes([new KeyValuePair<string, object>("cell", cell)]);
                }

                // A detector, because it is given the service provider when a telemetry provider starts,
                // which is when the host's own GatewayBuild can be resolved. Added last: a later detector's
                // attribute wins, so a service.version in OTEL_RESOURCE_ATTRIBUTES does not rename the build
                // (contracts/telemetry.md -> The build version):
                // https://github.com/open-telemetry/opentelemetry-dotnet/blob/core-1.19.1/src/OpenTelemetry/Resources/ResourceBuilder.cs.
                resource.AddDetector(services => new BuildVersionDetector(services.GetRequiredService<GatewayBuild>()));
            })
            .WithTracing(tracing =>
            {
                tracing
                    .AddAspNetCoreInstrumentation(options =>
                        // The instrumentation already replaces query values with "Redacted"
                        // (https://github.com/open-telemetry/opentelemetry-dotnet-contrib/blob/main/src/OpenTelemetry.Instrumentation.AspNetCore/README.md);
                        // dropping the tag keeps that true if the switch that turns it off is set.
                        options.EnrichWithHttpRequest = (activity, _) => activity.SetTag("url.query", null))
                    .AddHttpClientInstrumentation(options =>
                        options.EnrichWithHttpRequestMessage = (activity, request) =>
                        {
                            if (request.RequestUri is { } uri)
                            {
                                activity.SetTag("url.full", uri.GetLeftPart(UriPartial.Path));
                            }
                        })
                    // contracts/telemetry.md -> The instruments: platform sources are named
                    // "Platform.<Project>"; YARP's own source names the forwarding span.
                    .AddSource("Platform.*")
                    .AddSource("Yarp.ReverseProxy");
                if (!string.IsNullOrWhiteSpace(otlp))
                {
                    tracing.AddOtlpExporter();
                }
            })
            .WithMetrics(metrics =>
            {
                metrics
                    .AddAspNetCoreInstrumentation()
                    .AddHttpClientInstrumentation()
                    // contracts/telemetry.md -> The instruments: "Platform.<Project>" and nothing else.
                    .AddMeter("Platform.*");
                if (!string.IsNullOrWhiteSpace(otlp))
                {
                    metrics.AddOtlpExporter();
                }
            });

        return builder;
    }

    /// <summary><c>service.version</c>, the build version (contracts/telemetry.md -> The build version).</summary>
    private sealed class BuildVersionDetector(GatewayBuild build) : IResourceDetector
    {
        public Resource Detect() => new([new KeyValuePair<string, object>("service.version", build.Version)]);
    }

    /// <summary>
    /// The gateway's own calls carry the W3C trace context and never a client's baggage (#1998). Two
    /// libraries each copy baggage from a request to the calls made for that request, so each is told
    /// not to.
    /// </summary>
    private static void PropagateTraceContextOnly(IServiceCollection services)
    {
        // OpenTelemetry's default propagator reads and writes baggage. Given this one, its instrumentation
        // leaves the headers to the framework:
        // https://github.com/open-telemetry/opentelemetry-dotnet-contrib/blob/Instrumentation.Http-1.19.0/src/OpenTelemetry.Instrumentation.Http/Implementation/HttpHandlerDiagnosticListener.cs.
        Sdk.SetDefaultTextMapPropagator(new TraceContextPropagator());

        // The propagator ASP.NET Core starts a request's activity with. The host has already registered the
        // default one, so a TryAdd would change nothing:
        // https://github.com/dotnet/aspnetcore/blob/v10.0.0/src/Hosting/Hosting/src/GenericHost/GenericWebHostBuilder.cs.
        services.AddSingleton<DistributedContextPropagator>(TraceContextOnlyPropagator.Instance);

        // YARP removes from a proxied request every header this one owns (TraceContextOnlyPropagator.Fields),
        // and the runtime's default owns baggage. With this one, the baggage a front end sends its own API
        // still arrives, as any header that contracts/upstream-contract.md does not name does:
        // https://github.com/dotnet/yarp/blob/v2.3.0/src/ReverseProxy/Forwarder/ForwarderHttpClientFactory.cs.
        DistributedContextPropagator.Current = TraceContextOnlyPropagator.Instance;
    }

    /// <summary>
    /// The request log line and the trace scope. It replaces the framework's default request log,
    /// which includes the query string: that log's category is held at Warning by
    /// <see cref="AddPlatformTelemetry"/>, and this stage writes the line in its place.
    /// </summary>
    public static IApplicationBuilder UsePlatformTelemetry(this IApplicationBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        RequestTelemetry telemetry = app.ApplicationServices.GetRequiredService<RequestTelemetry>();
        return app.Use(next => context => telemetry.InvokeAsync(context, next));
    }
}
