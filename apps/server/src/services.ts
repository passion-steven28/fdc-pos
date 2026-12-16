import { createAuth } from "@fdc-pos/auth";
import { createDb } from "@fdc-pos/db";

import { ENV } from "./env.server";

export const db = createDb(ENV);
export const auth = createAuth(ENV, db);
