import PlatformAdminConsole from "../../components/platform/PlatformAdminConsole";

export const metadata = {
  title: "Platform Super-Admin Console",
  description: "Multi-tenant SaaS governance, billing approvals, and platform analytics.",
  robots: { index: false, follow: false },
};

export default function PlatformAdminPage() {
  return <PlatformAdminConsole />;
}
