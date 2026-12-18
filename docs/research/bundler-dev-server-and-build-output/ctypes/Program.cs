using Microsoft.AspNetCore.StaticFiles;
var p = new FileExtensionContentTypeProvider();
foreach (var name in args)
{
    Console.WriteLine($"{name}\t{(p.TryGetContentType(name, out var t) ? t : "application/octet-stream (unknown extension)")}");
}
