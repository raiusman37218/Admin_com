import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Customers",
  description: "Customer directory, LTV analytics, and subscribers",
};

export default function CustomersPage() {
  return <AdminClientWrapper initialSection="Customers" />;
}
