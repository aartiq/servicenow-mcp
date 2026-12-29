import type { ChildProcess } from 'node:child_process';

/** Stop the servers and wait until they have ended. Windows keeps their folder locked until then. */
export async function stopServers(children: ChildProcess[]): Promise<void> {
  await Promise.all(children.map((c) => new Promise<void>((done) => {
    if (c.exitCode !== null || c.signalCode !== null) return done();
    c.once('exit', () => done());
    c.kill();
  })));
}
