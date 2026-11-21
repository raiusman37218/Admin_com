import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Price Calculator",
  description: "Optional manufacturing article cost & margin calculator",
};

export default function CalculatorPage() {
  return <AdminClientWrapper initialSection="Price Calculator" />;
}
