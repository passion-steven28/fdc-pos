import { createAuth } from "@fdc-pos/auth";
import { createDb } from "@fdc-pos/db";

import { ENV } from "./env.server";
import { createRepository } from "./modules/transactions/transactions.repository";
import { createStation } from "./station/runtime";
import { stationSettings } from "./station/settings";

export const db = createDb(ENV);
export const auth = createAuth(ENV, db);
const settings = stationSettings(ENV);
export const station = createStation(
	settings,
	createRepository(db, settings.station, settings.timeZone),
);
