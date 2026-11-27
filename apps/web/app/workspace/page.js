import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Workspace",
  description: "Multi-tenant e-commerce operations workspace",
};

export default function WorkspacePage() {
  return <AdminClientWrapper initialSection="Dashboard" />;
}
