/** Import this before anything that reads configuration. See launch.ts and utils/env-file.ts. */
import { prepareEnvironment } from './launch.js';

const result = prepareEnvironment(process.argv.slice(2), process.env, !process.stdout.isTTY && !process.stdin.isTTY);
if (result?.skippedConnection.length) {
  process.stderr.write(
    `[nowaikit] Using the instances saved by \`nowaikit setup\`. The connection settings in ${result.path} were not used ` +
      '(point SN_INSTANCES_CONFIG at an instances file to use something else).\n',
  );
}
