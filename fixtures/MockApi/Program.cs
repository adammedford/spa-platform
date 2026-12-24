using MockApi;

// The mock API's entry point. Two listeners in one process, configured from the task environment,
// which is what task 1.4 supplies: "the mock API container joins once its image exists, with its
// client allowlists set from the client ids of apps 1 and 2".
//
// Everything this reads has to come from configuration rather than from a fixture file, because a
// client id is created by Terraform and known to nobody before that.
//
// The keys, read by MockApiOptions.FromConfiguration (environment variables spell ':' as '__'):
//   MockApi:Issuer           required; the iss every token must carry.
//   MockApi:MetadataAddress  optional; the issuer's discovery document when absent.
//   MockApi:App1Client       required; the client the orders listener admits.
//   MockApi:App2Client       required; the client the reports listener admits.
//   MockApi:FragmentClients  optional (#1662); client ids separated by commas, as "id1,id2",
//                            blanks around an id and empty entries ignored. Each is admitted on
//                            /pad of both listeners, beside the listener's own app, and on no other
//                            route. The name says less than the value holds: the platform root
//                            lists each fragment's client and also the client of each app that has
//                            fragments (#1932), for O2's, O3's and O9's drives.
//                            Absent or empty, the listeners admit exactly what they did before.
//                            The Dockerfile sets no default for it: unset is the default.

IConfigurationRoot configuration = new ConfigurationBuilder()
    .AddEnvironmentVariables()
    .AddCommandLine(args)
    .Build();

// The two listeners the plan fixes, and only those. A task environment that named its own would be
// a second configuration path with nothing reading it, and the row fixes the pair.
MockApiOptions options = MockApiOptions.FromConfiguration(configuration);

await using MockApiHost host = await MockApiHost.StartAsync(options, CancellationToken.None);

foreach (ApiListenerOptions listener in options.Listeners)
{
    Console.WriteLine($"{listener.Name} listening on {host.BaseAddressOf(listener.Name)}, " +
                      $"audience {listener.Audience ?? "(none)"}, " +
                      $"clients {string.Join(", ", host.AdmissionOf(listener.Name).Clients)}");
}

await host.WaitForShutdownAsync();
