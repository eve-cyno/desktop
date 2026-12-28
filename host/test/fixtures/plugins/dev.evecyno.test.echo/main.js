// Provider of test.echo and test.other: `echo` answers with the text it was given; both interfaces have a `get`, with different results.
eveCyno.services.handle('test.echo', 'echo', params => ({ text: params.text }));
eveCyno.services.handle('test.echo', 'get', () => ({ text: 'echo-get' }));
eveCyno.services.handle('test.other', 'get', () => ({ text: 'other-get' }));
