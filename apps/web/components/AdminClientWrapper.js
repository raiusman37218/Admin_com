"use client";

import dynamic from "next/dynamic";
import { useTenant } from "../lib/tenantContext";
import AdminLoadingShell from "./AdminLoadingShell";
import AdminLogin from "./AdminLogin";

const AdminDashboard = dynamic(() => import("./AdminDashboard"), {
  ssr: false,
  loading: () => <AdminLoadingShell />,
});

export default function AdminClientWrapper({ initialSection = "" }) {
  const tenant = useTenant();

  if (tenant?.loading) {
    return <AdminLoadingShell />;
  }

  if (!tenant?.authenticated) {
    return <AdminLogin />;
  }

  return <AdminDashboard initialSection={initialSection} />;
}
