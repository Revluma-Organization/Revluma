/**
 * Imported first by main.tsx, before the auth store is created, so a support
 * link's token is adopted (and removed from the address bar) before anything
 * reads auth storage or renders.
 */
import { bootSupportMode } from "./supportMode";

bootSupportMode();
