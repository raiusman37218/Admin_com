import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Couriers",
  description: "Connected shipping carriers and routing configuration",
};

export default function CouriersPage() {
  return <AdminClientWrapper initialSection="Couriers" />;
}
