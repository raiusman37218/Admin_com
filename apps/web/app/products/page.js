import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Products",
  description: "Multi-industry product catalog, pricing, and bulk editing",
};

export default function ProductsPage() {
  return <AdminClientWrapper initialSection="Products" />;
}
