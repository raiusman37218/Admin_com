import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Finances",
  description: "Cashbook, profit & loss, settlements, and supplier payables",
};

export default function FinancesPage() {
  return <AdminClientWrapper initialSection="Finances" />;
}
