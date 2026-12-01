/**
 * One Mongoose connection, shared by every model and reused across serverless
 * invocations.
 *
 * A serverless function is frozen between requests rather than torn down, so
 * module scope survives. Connecting once and hanging on to the promise is the
 * difference between one connection per instance and one per request — the
 * latter exhausts an Atlas cluster's connection limit under any real traffic.
 *
 * ## One database per site
 *
 * The private record holds a home address and a date of birth. So each site
 * gets its own DATABASE, named after it, rather than sharing one with a `kind`
 * column or a collection-name prefix to keep them apart.
 *
 * The reason is what the isolation is made of. A filter or a prefix is a
 * convention: it holds until one query forgets it, and the failure is silent
 * and reads someone else's record. A database boundary is enforced by the
 * server — an Atlas user scoped to `readWrite` on one database cannot read
 * another, whatever the application asks for. Same cluster, same connection
 * string shape, one less thing that has to be remembered correctly.
 *
 * It also means a URI pointed at an existing cluster touches nothing that is
 * already there: the default database name comes from the profile, never from
 * whatever the URI happened to end in.
 */

import { DATABASE_URI, MONGODB_DB, MONGODB_URI } from 'astro:env/server';
import type mongooseType from 'mongoose';

export type Mongoose = typeof mongooseType;

/**
 * The connection string, under either name.
 *
 * `DATABASE_URI` is the canonical one and is what the Vercel projects already
 * carry; `MONGODB_URI` is accepted so a fresh deployment can use the obvious
 * name.
 */
function uri(): string | undefined {
  return DATABASE_URI || MONGODB_URI || undefined;
}

/** True when a Mongo connection string is configured. */
export function mongoConfigured(): boolean {
  return Boolean(uri());
}

let pending: Promise<Mongoose> | null = null;

/**
 * The connected Mongoose instance.
 *
 * `mongoose` is imported lazily so that a deployment running on the dev file
 * store never pays for loading it, and so nothing drags a Node-only driver
 * into a client bundle.
 */
export async function mongo(): Promise<Mongoose> {
  const connectionString = uri();
  if (!connectionString) throw new Error('DATABASE_URI is not set.');
  if (pending) return pending;

  pending = (async () => {
    const mongoose = (await import('mongoose')).default;
    // Reject a query naming a path the schema does not declare. `'throw'`
    // rather than `true`, because `true` deletes the unknown path from the
    // filter instead of complaining: a typo in a field name then widens the
    // query rather than narrowing it, and a lookup meant to find one document
    // finds every document. Every filter we issue names a declared path.
    mongoose.set('strictQuery', 'throw');
    // Imported here rather than at module scope so that a deployment on the
    // dev file store never loads the model layer at all.
    const { default: spec } = await import('@profile/data/model');
    await mongoose.connect(connectionString, {
      // `MONGODB_DB` is the override for a deployment that wants to name its
      // own; without it the profile names it, and never the URI's path.
      dbName: MONGODB_DB || spec.kind,
      // Small on purpose. Every warm serverless instance holds its own pool,
      // so the cluster sees `instances × maxPoolSize` connections.
      maxPoolSize: 5,
      // Fail fast. The default 30s would burn a function's whole budget
      // waiting on a cluster that is not going to answer.
      serverSelectionTimeoutMS: 5_000,
    });
    return mongoose;
  })().catch((err) => {
    // A rejected promise left in the cache would make one transient failure
    // permanent for the life of the instance.
    pending = null;
    throw err;
  });

  return pending;
}

/** Closes the connection. For self-checks and scripts; serverless never calls it. */
export async function disconnectMongo(): Promise<void> {
  if (!pending) return;
  const mongoose = await pending.catch(() => null);
  pending = null;
  await mongoose?.disconnect();
}
