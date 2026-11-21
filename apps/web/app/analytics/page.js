import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Analytics & Reports",
  description: "11-report e-commerce analytics suite, multi-currency P&L, SKU profitability, and tax/FX configuration",
};

export default function AnalyticsPage() {
  return <AdminClientWrapper initialSection="Analytics" />;
}
