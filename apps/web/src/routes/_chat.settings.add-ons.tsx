import { createFileRoute } from "@tanstack/react-router";

import { AddOnsSettingsPanel } from "../components/settings/AddOnsSettings";

function SettingsAddOnsRoute() {
  return <AddOnsSettingsPanel />;
}

export const Route = createFileRoute("/_chat/settings/add-ons")({
  component: SettingsAddOnsRoute,
});
