import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Courier Operations",
  description: "Live courier shipment queue and tracking sync",
};

export default function CourierOpsPage() {
  return <AdminClientWrapper initialSection="Courier Ops" />;
}
