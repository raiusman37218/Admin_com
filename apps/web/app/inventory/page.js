import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Inventory",
  description: "Multi-warehouse inventory, stock transfers, and purchase orders",
};

export default function InventoryPage() {
  return <AdminClientWrapper initialSection="Inventory" />;
}
