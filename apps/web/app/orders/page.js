import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Orders",
  description: "Order management, fulfillment pipeline, and bulk operations",
};

export default function OrdersPage() {
  return <AdminClientWrapper initialSection="Orders" />;
}
