import type { BetterFetchOption } from "better-auth/client";
import { redirect } from "react-router";

import { authClient } from "@/lib/auth-client";

import type { Route } from "./+types/dashboard";

export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  const fetchOptions = {
    signal: request.signal,
    throw: true,
  } satisfies BetterFetchOption;
  const session = await authClient.getSession({ fetchOptions });
  if (!session) throw redirect("/login");
  return { user: session.user };
}

export function HydrateFallback() {
  return <div>Loading...</div>;
}

export default function Dashboard({ loaderData }: Route.ComponentProps) {
  const { user } = loaderData;

  return (
    <div>
      <h1>Dashboard</h1>
      <p>Welcome {user.name}</p>
    </div>
  );
}
