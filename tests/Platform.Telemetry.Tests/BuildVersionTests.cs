using Microsoft.Extensions.DependencyInjection;
using OpenTelemetry;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;
using Platform.Abstractions;

namespace Platform.Telemetry.Tests;

/// <summary>
/// The build version as <c>service.version</c> on the resource traces and metrics are exported with
/// (contracts/telemetry.md -> "The build version"; ADR-0047 decision 2; #1773). The resource is read off
/// each provider, which is where an exporter reads it:
/// https://github.com/open-telemetry/opentelemetry-dotnet/blob/core-1.19.1/src/OpenTelemetry/ProviderExtensions.cs.
/// </summary>
public sealed class BuildVersionTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static void AssertResource(BaseProvider provider, string version)
    {
        Dictionary<string, object> attributes = provider.GetResource().Attributes.ToDictionary(StringComparer.Ordinal);
        Assert.Equal(version, attributes["service.version"]);
        Assert.Equal("spa-gateway", attributes["service.name"]);
        Assert.Equal("test-cell", attributes["cell"]);
    }

    private static void AssertBothResources(TelemetryHost host, string version)
    {
        AssertResource(host.Services.GetRequiredService<TracerProvider>(), version);
        AssertResource(host.Services.GetRequiredService<MeterProvider>(), version);
    }

    // Mutation: leaving out the resource detector in AddPlatformTelemetry turns all three red.
    [Fact]
    public async Task Spans_and_metrics_name_the_build_the_process_runs()
    {
        await using TelemetryHost host = await TelemetryHost.StartAsync(Ct);

        AssertBothResources(host, GatewayBuild.Current.Version);
        Assert.Same(GatewayBuild.Current, host.Services.GetRequiredService<GatewayBuild>());
    }

    // Mutations: AddSingleton for TryAddSingleton, or GatewayBuild.Current for the resolved build, turns this red.
    [Fact]
    public async Task A_host_that_registered_its_own_build_first_keeps_it()
    {
        await using TelemetryHost host = await TelemetryHost.StartAsync(Ct,
            registeredFirst: services => services.AddSingleton(new GatewayBuild("test-1")));

        AssertBothResources(host, "test-1");
    }

    // Mutation: reading the environment's attributes again after the build version turns this red.
    [Fact]
    public async Task No_environment_setting_makes_a_build_report_another_version()
    {
        // OTEL_RESOURCE_ATTRIBUTES is read from the host's configuration, which the environment feeds. Its
        // second attribute is the control: the setting was read.
        await using TelemetryHost host = await TelemetryHost.StartAsync(Ct, configuration: new Dictionary<string, string?>
        {
            ["OTEL_RESOURCE_ATTRIBUTES"] = "service.version=from-the-environment,test.control=read",
        });

        AssertBothResources(host, GatewayBuild.Current.Version);
        Assert.Contains(new KeyValuePair<string, object>("test.control", "read"),
            host.Services.GetRequiredService<TracerProvider>().GetResource().Attributes);
    }
}
