import express from "express";
import {
  connectorsRouter as originalConnectorsRouter,
  sanitizeActionForUser,
} from "./router-original.js";
import { shuttleConnectRouter } from "../connect/shuttle-router.js";

export { sanitizeActionForUser };

// The Shuttle and LumaLoop consent and token routes must not pass through the
// connector session gate. Both apps share the same link settings and tables;
// the state prefix selects the app. Mount them first, then hand every other
// path to the original router, which keeps its own requireSession gate.
export const connectorsRouter = express.Router();
connectorsRouter.use("/shuttle", shuttleConnectRouter);
connectorsRouter.use("/lumaloop", shuttleConnectRouter);
connectorsRouter.use(originalConnectorsRouter);
