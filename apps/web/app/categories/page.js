import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Categories",
  description: "Catalog categories and collections",
};

export default function CategoriesPage() {
  return <AdminClientWrapper initialSection="Categories" />;
}
