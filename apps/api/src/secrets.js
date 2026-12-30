import { GetParametersByPathCommand, SSMClient } from '@aws-sdk/client-ssm';

/**
 * On AWS, passwords and keys live encrypted in Parameter Store. This copies them
 * into the environment at startup, so they are never in a file, an image, Terraform
 * or GitHub. Without SECRETS_PATH (local development) it does nothing.
 *
 * "/eventsphere/prod/DATABASE_URL" becomes DATABASE_URL.
 */
export async function loadSecrets(env = process.env) {
  const path = env.SECRETS_PATH;
  if (!path) return;
  const client = new SSMClient({ region: env.AWS_REGION });
  try {
    let NextToken;
    do {
      const page = await client.send(new GetParametersByPathCommand({ Path: path, WithDecryption: true, NextToken }));
      for (const { Name, Value } of page.Parameters ?? []) env[Name.slice(path.length + 1)] = Value;
      ({ NextToken } = page);
    } while (NextToken);
  } finally {
    client.destroy();
  }
}
