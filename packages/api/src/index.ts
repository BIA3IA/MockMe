import "dotenv/config";

import { serve } from "@hono/node-server";
import { Hono } from "hono";

import { managementRoutes } from "./control-plane/management.js";
import { gatewayRoutes } from "./runtime/gateway.js";

const PORT_MANAGEMENT = Number(process.env.PORT_MANAGEMENT ?? 4000);
const PORT_GATEWAY = Number(process.env.PORT_GATEWAY ?? 4001);

// Control Plane: Management API, prefisso /api, porta dedicata.
const managementApp = new Hono();
managementApp.route("/api", managementRoutes);

// Runtime Plane: Mock Gateway, path radice (nessun prefisso), porta dedicata.
const gatewayApp = new Hono();
gatewayApp.route("/", gatewayRoutes);

serve({ fetch: managementApp.fetch, port: PORT_MANAGEMENT }, (info) => {
  console.log(`Management API (Control Plane) listening on http://localhost:${info.port}/api`);
});

serve({ fetch: gatewayApp.fetch, port: PORT_GATEWAY }, (info) => {
  console.log(`Mock Gateway (Runtime Plane) listening on http://localhost:${info.port}`);
});
