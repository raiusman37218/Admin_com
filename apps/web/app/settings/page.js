import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Settings",
  description: "Workspace, store, team, roles, invitations, and audit log settings",
};

export default function SettingsPage() {
  return <AdminClientWrapper initialSection="Settings" />;
}
