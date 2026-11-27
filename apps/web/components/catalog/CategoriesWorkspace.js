"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Archive,
  ArrowDown,
  ArrowUp,
  Boxes,
  ChevronDown,
  ChevronRight,
  Edit,
  ExternalLink,
  Folder,
  FolderPlus,
  FolderTree,
  Globe,
  List,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Search,
  Store,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import { slugifyCategory } from "../../data/store";

export default function CategoriesWorkspace({
  categories = [],
  products = [],
  onSave,
  onArchive,
  saving = false,
  needsSetup = false,
  onConfirmAction,
  onNavigateToProducts,
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState("all"); // 'all' | 'main' | 'sub' | 'archived'
  const [viewMode, setViewMode] = useState("tree"); // 'tree' | 'table'
  const [editing, setEditing] = useState(null); // category object or null
  const [expandedSlugs, setExpandedSlugs] = useState(new Set());

  // Split categories
  const visibleCategories = useMemo(
    () => categories.filter((c) => c.status !== "Archived"),
    [categories]
  );
  const archivedCategories = useMemo(
    () => categories.filter((c) => c.status === "Archived"),
    [categories]
  );
  const mainCategories = useMemo(
    () => visibleCategories.filter((c) => !c.parentSlug),
    [visibleCategories]
  );
  const subCategories = useMemo(
    () => visibleCategories.filter((c) => Boolean(c.parentSlug)),
    [visibleCategories]
  );

  // Initialize expanded slugs only for main categories that have subcategories
  useEffect(() => {
    if (mainCategories.length > 0 && expandedSlugs.size === 0) {
      const withChildren = mainCategories
        .filter((cat) => visibleCategories.some((c) => c.parentSlug === cat.slug))
        .map((c) => c.slug);
      setExpandedSlugs(new Set(withChildren));
    }
  }, [mainCategories, visibleCategories]);

  // Product count helper
  function getCategoryProductCount(category) {
    if (!category || !products.length) return 0;
    if (category.parentSlug) {
      return products.filter(
        (p) => String(p.subcategory || "").toLowerCase() === category.slug.toLowerCase()
      ).length;
    }
    return products.filter(
      (p) =>
        String(p.category || "").toLowerCase() === category.name.toLowerCase() ||
        String(p.categorySlug || "").toLowerCase() === category.slug.toLowerCase()
    ).length;
  }

  // Total products mapped across all active categories
  const totalMappedProducts = useMemo(() => {
    if (!products.length || !visibleCategories.length) return 0;
    const activeCategoryNames = new Set(
      visibleCategories.filter((c) => !c.parentSlug).map((c) => c.name.toLowerCase())
    );
    const activeSubcategorySlugs = new Set(
      visibleCategories.filter((c) => c.parentSlug).map((c) => c.slug.toLowerCase())
    );
    return products.filter(
      (p) =>
        activeCategoryNames.has(String(p.category || "").toLowerCase()) ||
        activeSubcategorySlugs.has(String(p.subcategory || "").toLowerCase())
    ).length;
  }, [products, visibleCategories]);

  // Toggle card expansion
  function toggleExpanded(slug) {
    setExpandedSlugs((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) {
        next.delete(slug);
      } else {
        next.add(slug);
      }
      return next;
    });
  }

  // Open modal for new main category
  function openNewMainCategory() {
    setEditing({
      parentSlug: "",
      status: "Active",
      sortOrder: (mainCategories.length + 1) * 10,
      showInHeader: true,
      showOnHomepage: true,
      showInFooter: false,
      showInSearch: true,
    });
  }

  // Open modal for new subcategory
  function openNewSubcategory(parentCategory = null) {
    const parent = parentCategory || mainCategories[0];
    const siblings = parent
      ? visibleCategories.filter((c) => c.parentSlug === parent.slug)
      : [];
    setEditing({
      parentSlug: parent ? parent.slug : "",
      status: "Active",
      sortOrder: (siblings.length + 1) * 10,
      showInHeader: true,
      showOnHomepage: true,
      showInFooter: false,
      showInSearch: true,
    });
    if (parent) {
      setExpandedSlugs((prev) => new Set(prev).add(parent.slug));
    }
  }

  // Reorder categories
  function moveCategory(category, direction) {
    const siblings = visibleCategories
      .filter((item) => (item.parentSlug || "") === (category.parentSlug || ""))
      .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));
    const index = siblings.findIndex((item) => item.id === category.id || item.slug === category.slug);
    if (index === -1) return;
    const target = siblings[index + direction];
    if (!target) return;

    const currentOrder = Number(category.sortOrder) || (index + 1) * 10;
    const targetOrder = Number(target.sortOrder) || (index + direction + 1) * 10;
    const finalCurrentOrder = currentOrder === targetOrder ? currentOrder + direction : targetOrder;

    onSave({ ...category, sortOrder: finalCurrentOrder });
    onSave({ ...target, sortOrder: currentOrder });
  }

  // Archive category with confirmation
  function handleArchive(category) {
    const count = getCategoryProductCount(category);
    const isSub = Boolean(category.parentSlug);
    const childCount = isSub
      ? 0
      : visibleCategories.filter((item) => item.parentSlug === category.slug).length;

    const warningMsg = isSub
      ? `Are you sure you want to archive subcategory "${category.name}"?${
          count > 0 ? ` ${count} product${count === 1 ? "" : "s"} are mapped to this subcategory.` : ""
        } It will be hidden from storefront navigation. Products will not be deleted.`
      : `Are you sure you want to archive collection "${category.name}"?${
          count > 0 ? ` ${count} product${count === 1 ? "" : "s"} are mapped to it.` : ""
        }${
          childCount > 0 ? ` ${childCount} nested subcategor${childCount === 1 ? "y" : "ies"} will also be hidden.` : ""
        } It will be hidden from storefront navigation. Products will not be deleted.`;

    if (typeof onConfirmAction === "function") {
      onConfirmAction({
        title: `Archive ${isSub ? "Subcategory" : "Main Category"}`,
        message: warningMsg,
        confirmLabel: "Archive Category",
        danger: true,
        onConfirm: () => onArchive(category, false),
      });
    } else if (window.confirm(warningMsg)) {
      onArchive(category, false);
    }
  }

  // Permanent delete for archived category
  function handlePermanentDelete(category) {
    const warningMsg = `Permanently delete "${category.name}" from the database? This action cannot be undone.`;
    if (typeof onConfirmAction === "function") {
      onConfirmAction({
        title: "Permanently Delete Category",
        message: warningMsg,
        confirmLabel: "Delete Forever",
        danger: true,
        onConfirm: () => onArchive(category, true),
      });
    } else if (window.confirm(warningMsg)) {
      onArchive(category, true);
    }
  }

  // Restore archived category
  function handleRestore(category) {
    onSave({ ...category, status: "Active" });
  }

  // Filter categories according to search and active tab
  const filteredMainCategories = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return mainCategories.filter((cat) => {
      if (activeTab === "sub") return false;
      if (!query) return true;
      const matchesMain =
        cat.name.toLowerCase().includes(query) ||
        cat.slug.toLowerCase().includes(query) ||
        (cat.description || "").toLowerCase().includes(query);
      const matchesAnyChild = visibleCategories.some(
        (child) =>
          child.parentSlug === cat.slug &&
          (child.name.toLowerCase().includes(query) ||
            child.slug.toLowerCase().includes(query) ||
            (child.description || "").toLowerCase().includes(query))
      );
      return matchesMain || matchesAnyChild;
    });
  }, [mainCategories, visibleCategories, searchQuery, activeTab]);

  const filteredArchivedCategories = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return archivedCategories.filter((cat) => {
      if (!query) return true;
      return (
        cat.name.toLowerCase().includes(query) ||
        cat.slug.toLowerCase().includes(query) ||
        (cat.description || "").toLowerCase().includes(query)
      );
    });
  }, [archivedCategories, searchQuery]);

  const tableRows = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    let source = [];
    if (activeTab === "archived") {
      source = archivedCategories;
    } else if (activeTab === "main") {
      source = mainCategories;
    } else if (activeTab === "sub") {
      source = subCategories;
    } else {
      source = visibleCategories;
    }

    if (!query) return source;
    return source.filter(
      (c) =>
        c.name.toLowerCase().includes(query) ||
        c.slug.toLowerCase().includes(query) ||
        (c.parentSlug || "").toLowerCase().includes(query) ||
        (c.description || "").toLowerCase().includes(query)
    );
  }, [visibleCategories, archivedCategories, mainCategories, subCategories, activeTab, searchQuery]);

  return (
    <div className="shopifyCategoryWorkspace">
      {/* Workspace Header */}
      <div className="shopifyCategoryHeader">
        <div className="shopifyCategoryTitleGroup">
          <h1>Collections &amp; Categories</h1>
          <p>
            Organize storefront collections, manage hierarchical subcategories, configure SEO, and control
            navigation placement.
          </p>
        </div>
        <div className="shopifyCategoryHeaderActions">
          <button
            type="button"
            className="shopifySecondaryBtn"
            onClick={() => openNewSubcategory()}
            disabled={saving || !mainCategories.length}
          >
            <FolderPlus size={15} />
            <span>Add Subcategory</span>
          </button>
          <button
            type="button"
            className="shopifyPrimaryBtn"
            onClick={openNewMainCategory}
            disabled={saving}
          >
            <Plus size={16} />
            <span>Add Main Category</span>
          </button>
        </div>
      </div>

      {/* PostgreSQL table setup warning if needed */}
      {needsSetup && (
        <div className="adminErrorBanner" style={{ marginBottom: 20 }}>
          <AlertCircle size={16} />
          <span>
            Category database migration is pending. Run <b>npm run db:migrate</b> to provision the catalog categories schema.
          </span>
        </div>
      )}

      {/* 4-Stat Metric Strip */}
      <div className="shopifyCategoryStatsGrid">
        <div className="shopifyCategoryStatCard">
          <div className="shopifyCategoryStatIcon">
            <Folder size={20} />
          </div>
          <div className="shopifyCategoryStatInfo">
            <b>{mainCategories.length}</b>
            <span>Main Collections</span>
          </div>
        </div>

        <div className="shopifyCategoryStatCard">
          <div className="shopifyCategoryStatIcon sub">
            <FolderTree size={20} />
          </div>
          <div className="shopifyCategoryStatInfo">
            <b>{subCategories.length}</b>
            <span>Subcategories</span>
          </div>
        </div>

        <div className="shopifyCategoryStatCard">
          <div className="shopifyCategoryStatIcon visible">
            <Store size={20} />
          </div>
          <div className="shopifyCategoryStatInfo">
            <b>{visibleCategories.length}</b>
            <span>Live on Storefront</span>
          </div>
        </div>

        <div
          className="shopifyCategoryStatCard"
          style={{ cursor: onNavigateToProducts ? "pointer" : "default" }}
          onClick={() => onNavigateToProducts && onNavigateToProducts("")}
          title="Click to view all products"
        >
          <div className="shopifyCategoryStatIcon products">
            <Boxes size={20} />
          </div>
          <div className="shopifyCategoryStatInfo">
            <b>{totalMappedProducts}</b>
            <span>Products Mapped</span>
          </div>
        </div>
      </div>

      {/* Toolbar: Search, Filter Tabs, and View Mode Toggle */}
      <div className="shopifyCategoryToolbar">
        <div className="shopifyCategorySearchBox">
          <Search size={15} color="#6a7c70" />
          <input
            type="text"
            aria-label="Search categories"
            placeholder="Search by collection, subcategory, slug..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Clear category search"
              onClick={() => setSearchQuery("")}
              style={{ background: "transparent", border: "none", cursor: "pointer", padding: 0 }}
            >
              <X size={14} color="#8a93a6" />
            </button>
          )}
        </div>

        <div className="shopifyCategoryTabs">
          <button
            type="button"
            className={`shopifyCategoryTabBtn ${activeTab === "all" ? "active" : ""}`}
            onClick={() => setActiveTab("all")}
          >
            <span>All</span>
            <span className="shopifyCategoryTabCount">{visibleCategories.length}</span>
          </button>
          <button
            type="button"
            className={`shopifyCategoryTabBtn ${activeTab === "main" ? "active" : ""}`}
            onClick={() => setActiveTab("main")}
          >
            <span>Main Collections</span>
            <span className="shopifyCategoryTabCount">{mainCategories.length}</span>
          </button>
          <button
            type="button"
            className={`shopifyCategoryTabBtn ${activeTab === "sub" ? "active" : ""}`}
            onClick={() => setActiveTab("sub")}
          >
            <span>Subcategories</span>
            <span className="shopifyCategoryTabCount">{subCategories.length}</span>
          </button>
          <button
            type="button"
            className={`shopifyCategoryTabBtn ${activeTab === "archived" ? "active" : ""}`}
            onClick={() => setActiveTab("archived")}
          >
            <span>Archived</span>
            <span className="shopifyCategoryTabCount">{archivedCategories.length}</span>
          </button>
        </div>

        <div className="shopifyViewModeToggle">
          <button
            type="button"
            className={`shopifyViewModeBtn ${viewMode === "tree" ? "active" : ""}`}
            onClick={() => setViewMode("tree")}
            title="Tree View with nested subcategories"
          >
            <FolderTree size={14} />
            <span>Tree</span>
          </button>
          <button
            type="button"
            className={`shopifyViewModeBtn ${viewMode === "table" ? "active" : ""}`}
            onClick={() => setViewMode("table")}
            title="Table View"
          >
            <List size={14} />
            <span>Table</span>
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      {viewMode === "tree" ? (
        activeTab === "archived" ? (
          /* Tree view for Archived items */
          <div className="shopifyCategoryTreeList">
            {filteredArchivedCategories.map((category) => {
              const count = getCategoryProductCount(category);
              const isSub = Boolean(category.parentSlug);
              return (
                <div key={category.id || category.slug} className="shopifyCategoryCard">
                  <div className="shopifyCategoryCardHeader">
                    <div className="shopifyCategoryCardLeft">
                      <img
                        src={category.image || "/brand-mark.svg"}
                        alt={category.name}
                        className="shopifyCategoryThumb"
                        onError={(e) => {
                          e.currentTarget.src = "/brand-mark.svg";
                        }}
                      />
                      <div className="shopifyCategoryDetails">
                        <div className="shopifyCategoryTitleRow">
                          <span className="shopifyCategoryName">{category.name}</span>
                          <span className="statusBadge archived">Archived</span>
                          {isSub && <span className="shopifyPlacementPill">Subcategory of {category.parentSlug}</span>}
                        </div>
                        <div className="shopifyCategoryMetaRow">
                          <span>{category.description || "No description"}</span>
                          <span>•</span>
                          <span>{count} products affected</span>
                        </div>
                      </div>
                    </div>
                    <div className="shopifyCategoryCardRight">
                      <button
                        type="button"
                        className="shopifySecondaryBtn"
                        onClick={() => handleRestore(category)}
                        disabled={saving}
                      >
                        <RotateCcw size={13} />
                        <span>Restore</span>
                      </button>
                      <button
                        type="button"
                        className="shopifyDangerBtn"
                        onClick={() => handlePermanentDelete(category)}
                        disabled={saving}
                      >
                        <Trash2 size={13} />
                        <span>Delete Forever</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {!filteredArchivedCategories.length && (
              <div className="unifiedEmptyState">
                <div className="emptyStateIcon">
                  <Archive />
                </div>
                <h3>No Archived Categories</h3>
                <p>When you archive a category, it will safely appear here where you can restore it anytime.</p>
              </div>
            )}
          </div>
        ) : (
          /* Standard Tree View */
          <div className="shopifyCategoryTreeList">
            {filteredMainCategories.map((category) => {
              const count = getCategoryProductCount(category);
              const isExpanded = expandedSlugs.has(category.slug);
              const children = visibleCategories.filter((item) => item.parentSlug === category.slug);
              const query = searchQuery.trim().toLowerCase();
              const matchingChildren = query
                ? children.filter(
                    (c) =>
                      c.name.toLowerCase().includes(query) ||
                      c.slug.toLowerCase().includes(query) ||
                      (c.description || "").toLowerCase().includes(query)
                  )
                : children;

              return (
                <div key={category.id || category.slug} className="shopifyCategoryCard">
                  {/* Master Card Header */}
                  <div className="shopifyCategoryCardHeader">
                    <div className="shopifyCategoryCardLeft">
                      <button
                        type="button"
                        className="shopifyIconBtn"
                        onClick={() => toggleExpanded(category.slug)}
                        title={isExpanded ? "Collapse subcategories" : "Expand subcategories"}
                        aria-label={isExpanded ? `Collapse ${category.name}` : `Expand ${category.name}`}
                      >
                        {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                      </button>

                      <img
                        src={category.image || "/brand-mark.svg"}
                        alt={category.name}
                        className="shopifyCategoryThumb"
                        onError={(e) => {
                          e.currentTarget.src = "/brand-mark.svg";
                        }}
                      />

                      <div className="shopifyCategoryDetails">
                        <div className="shopifyCategoryTitleRow">
                          <span className="shopifyCategoryName">{category.name}</span>
                          <span
                            className={`statusBadge ${
                              category.status === "Active" ? "activeStatus" : "processing"
                            }`}
                          >
                            {category.status}
                          </span>
                          <a
                            href={`/category/${category.slug}`}
                            target="_blank"
                            rel="noreferrer"
                            className="shopifyCategorySlugLink"
                            title="Open storefront category page in new tab"
                          >
                            <span>/category/{category.slug}</span>
                            <ExternalLink size={10} />
                          </a>
                        </div>

                        <div className="shopifyCategoryMetaRow">
                          {/* Storefront placement pills */}
                          {category.showInHeader && <span className="shopifyPlacementPill">Header</span>}
                          {category.showOnHomepage && <span className="shopifyPlacementPill">Home</span>}
                          {category.showInFooter && <span className="shopifyPlacementPill">Footer</span>}
                          {category.showInSearch && <span className="shopifyPlacementPill">Search</span>}

                          {/* Product count pill */}
                          <span
                            className="shopifyProductCountPill"
                            onClick={() => onNavigateToProducts && onNavigateToProducts(category.name)}
                            title="Click to view products in this collection"
                          >
                            <Boxes size={11} />
                            <span>{count} products</span>
                          </span>

                          <span>•</span>
                          <span>{children.length} subcategories</span>
                        </div>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="shopifyCategoryCardRight">
                      <button
                        type="button"
                        className="shopifyIconBtn"
                        onClick={() => moveCategory(category, -1)}
                        disabled={saving}
                        title="Move Up"
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="shopifyIconBtn"
                        onClick={() => moveCategory(category, 1)}
                        disabled={saving}
                        title="Move Down"
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="shopifyActionBtn"
                        onClick={() => openNewSubcategory(category)}
                        disabled={saving}
                        title="Add subcategory inside this collection"
                      >
                        <Plus size={13} />
                        <span>Subcategory</span>
                      </button>
                      <button
                        type="button"
                        className="shopifyActionBtn"
                        onClick={() => setEditing(category)}
                        disabled={saving}
                        title="Edit collection details"
                      >
                        <Edit size={13} />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        className="shopifyDangerBtn"
                        onClick={() => handleArchive(category)}
                        disabled={saving}
                        title="Archive collection"
                      >
                        <Archive size={13} />
                        <span>Archive</span>
                      </button>
                    </div>
                  </div>

                  {/* Nested Subcategories Container */}
                  {isExpanded && (
                    <div className="shopifySubcategoryContainer">
                      <div className="shopifySubcategoryHeader">
                        <span>Nested Subcategories ({children.length})</span>
                        <button
                          type="button"
                          className="shopifyActionBtn"
                          onClick={() => openNewSubcategory(category)}
                          disabled={saving}
                          style={{ fontSize: 11, padding: "3px 8px" }}
                        >
                          <Plus size={12} />
                          <span>Add to {category.name}</span>
                        </button>
                      </div>

                      {matchingChildren.length > 0 ? (
                        <div className="shopifySubcategoryList">
                          {matchingChildren.map((sub) => {
                            const subProductCount = getCategoryProductCount(sub);
                            return (
                              <div key={sub.id || sub.slug} className="shopifySubcategoryRow">
                                <div className="shopifySubcategoryLeft">
                                  <span className="shopifySubTreeBranch">↳</span>
                                  <img
                                    src={sub.image || "/brand-mark.svg"}
                                    alt={sub.name}
                                    className="shopifySubcategoryThumb"
                                    onError={(e) => {
                                      e.currentTarget.src = "/brand-mark.svg";
                                    }}
                                  />
                                  <div className="shopifySubcategoryDetails">
                                    <div className="shopifyCategoryTitleRow">
                                      <span className="shopifySubcategoryTitle">{sub.name}</span>
                                      <span
                                        className={`statusBadge ${
                                          sub.status === "Active" ? "activeStatus" : "processing"
                                        }`}
                                      >
                                        {sub.status}
                                      </span>
                                      <a
                                        href={`/category/${category.slug}/${sub.slug}`}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="shopifyCategorySlugLink"
                                        title="Open subcategory page in new tab"
                                      >
                                        <span>
                                          /category/{category.slug}/{sub.slug}
                                        </span>
                                        <ExternalLink size={10} />
                                      </a>
                                    </div>
                                    <div className="shopifySubcategoryMeta">
                                      <span className="shopifySubcategoryDesc">{sub.description || "No description"}</span>
                                      <span>•</span>
                                      <span
                                        className="shopifyProductCountPill"
                                        onClick={() => onNavigateToProducts && onNavigateToProducts(sub.name)}
                                        title="Click to view products in this subcategory"
                                      >
                                        <Boxes size={11} />
                                        <span>{subProductCount} products</span>
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                <div className="shopifySubcategoryRight">
                                  <button
                                    type="button"
                                    className="shopifyIconBtn"
                                    onClick={() => moveCategory(sub, -1)}
                                    disabled={saving}
                                    title="Move Up"
                                  >
                                    <ArrowUp size={13} />
                                  </button>
                                  <button
                                    type="button"
                                    className="shopifyIconBtn"
                                    onClick={() => moveCategory(sub, 1)}
                                    disabled={saving}
                                    title="Move Down"
                                  >
                                    <ArrowDown size={13} />
                                  </button>
                                  <button
                                    type="button"
                                    className="shopifyActionBtn"
                                    onClick={() => setEditing(sub)}
                                    disabled={saving}
                                  >
                                    <Edit size={12} />
                                    <span>Edit</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="shopifyDangerBtn"
                                    onClick={() => handleArchive(sub)}
                                    disabled={saving}
                                  >
                                    <Archive size={12} />
                                    <span>Archive</span>
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div
                          style={{
                            padding: "16px 0",
                            textAlign: "center",
                            color: "#7a8c80",
                            fontSize: 12.5,
                          }}
                        >
                          {query
                            ? `No subcategories in "${category.name}" match "${searchQuery}".`
                            : `No subcategories inside ${category.name} yet.`}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {!filteredMainCategories.length && (
              <div className="unifiedEmptyState">
                <div className="emptyStateIcon">
                  <Tags />
                </div>
                <h3>{searchQuery ? "No matching categories" : "No Main Collections Yet"}</h3>
                <p>
                  {searchQuery
                    ? `No categories or subcategories match "${searchQuery}". Try a different keyword or clear the search filter.`
                    : "Create your first main category to organize products across your storefront."}
                </p>
                {searchQuery ? (
                  <button type="button" className="emptyStateAction" onClick={() => setSearchQuery("")}>
                    Clear Search
                  </button>
                ) : (
                  <button type="button" className="emptyStateAction" onClick={openNewMainCategory}>
                    <Plus size={14} /> Add Main Category
                  </button>
                )}
              </div>
            )}
          </div>
        )
      ) : (
        /* Table View */
        <div className="shopifyCategoryTableCard">
          <table className="shopifyCategoryTable">
            <thead>
              <tr>
                <th>Category</th>
                <th>Hierarchy</th>
                <th>Store URL</th>
                <th>Products</th>
                <th>Placement</th>
                <th>Status</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((cat) => {
                const count = getCategoryProductCount(cat);
                const isSub = Boolean(cat.parentSlug);
                const isArchived = cat.status === "Archived";
                const url = isSub
                  ? `/category/${cat.parentSlug}/${cat.slug}`
                  : `/category/${cat.slug}`;

                return (
                  <tr key={cat.id || cat.slug}>
                    <td>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <img
                          src={cat.image || "/brand-mark.svg"}
                          alt={cat.name}
                          style={{
                            width: 36,
                            height: 36,
                            borderRadius: 6,
                            objectFit: "cover",
                            border: "1px solid #e5e8f0",
                          }}
                          onError={(e) => {
                            e.currentTarget.src = "/brand-mark.svg";
                          }}
                        />
                        <div>
                          <b style={{ display: "block", color: "#122a1e", fontSize: 13.5 }}>{cat.name}</b>
                          <small style={{ color: "#6a7c70", fontSize: 11.5 }}>
                            {cat.description ? `${cat.description.slice(0, 45)}...` : "No description"}
                          </small>
                        </div>
                      </div>
                    </td>
                    <td>
                      {isSub ? (
                        <span className="shopifyPlacementPill" style={{ color: "#1e40af", borderColor: "#bfdbfe" }}>
                          Sub of {cat.parentSlug}
                        </span>
                      ) : (
                        <span className="shopifyPlacementPill" style={{ color: "#166534", borderColor: "#bbf7d0" }}>
                          Main Collection
                        </span>
                      )}
                    </td>
                    <td>
                      <a
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="shopifyCategorySlugLink"
                        title="View on store"
                      >
                        <span>{url}</span>
                        <ExternalLink size={10} />
                      </a>
                    </td>
                    <td>
                      <span
                        className="shopifyProductCountPill"
                        onClick={() => onNavigateToProducts && onNavigateToProducts(cat.name)}
                      >
                        <Boxes size={11} />
                        <span>{count}</span>
                      </span>
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                        {cat.showInHeader && <span className="shopifyPlacementPill">Header</span>}
                        {cat.showOnHomepage && <span className="shopifyPlacementPill">Home</span>}
                        {cat.showInSearch && <span className="shopifyPlacementPill">Search</span>}
                        {!cat.showInHeader && !cat.showOnHomepage && !cat.showInSearch && (
                          <span style={{ fontSize: 11, color: "#9ca3af" }}>None</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <span
                        className={`statusBadge ${
                          cat.status === "Active"
                            ? "activeStatus"
                            : cat.status === "Archived"
                              ? "archived"
                              : "processing"
                        }`}
                      >
                        {cat.status}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                        {isArchived ? (
                          <>
                            <button
                              type="button"
                              className="shopifySecondaryBtn"
                              style={{ padding: "4px 8px", fontSize: 11 }}
                              onClick={() => handleRestore(cat)}
                              disabled={saving}
                            >
                              <RotateCcw size={11} />
                              <span>Restore</span>
                            </button>
                            <button
                              type="button"
                              className="shopifyDangerBtn"
                              style={{ padding: "4px 8px", fontSize: 11 }}
                              onClick={() => handlePermanentDelete(cat)}
                              disabled={saving}
                            >
                              <Trash2 size={11} />
                              <span>Delete</span>
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="shopifyActionBtn"
                              style={{ padding: "4px 8px", fontSize: 11 }}
                              onClick={() => setEditing(cat)}
                              disabled={saving}
                            >
                              <Edit size={11} />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              className="shopifyDangerBtn"
                              style={{ padding: "4px 8px", fontSize: 11 }}
                              onClick={() => handleArchive(cat)}
                              disabled={saving}
                            >
                              <Archive size={11} />
                              <span>Archive</span>
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!tableRows.length && (
                <tr>
                  <td colSpan="7">
                    <div className="unifiedEmptyState">
                      <h3>No categories found</h3>
                      <p>Try clearing your search query or tab filter.</p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Add / Edit Category Modal */}
      {editing && (
        <CategoryEditModal
          category={editing}
          mainCategories={mainCategories}
          onClose={() => !saving && setEditing(null)}
          onSave={async (payload) => {
            const success = await onSave(payload);
            if (success) {
              setEditing(null);
            }
          }}
          saving={saving}
        />
      )}
    </div>
  );
}

export function CategoryEditModal({ category, mainCategories = [], onClose, onSave, saving }) {
  const isEditing = Boolean(category?.id);
  const [name, setName] = useState(category?.name || "");
  const [slug, setSlug] = useState(category?.slug || "");
  const [isSlugLocked, setIsSlugLocked] = useState(Boolean(category?.slug));
  const [parentSlug, setParentSlug] = useState(category?.parentSlug || "");
  const [description, setDescription] = useState(category?.description || "");
  const [image, setImage] = useState(category?.image || "");
  const [imageAlt, setImageAlt] = useState(category?.imageAlt || "");
  const [status, setStatus] = useState(category?.status || "Active");
  const [sortOrder, setSortOrder] = useState(category?.sortOrder ?? 100);
  const [showInHeader, setShowInHeader] = useState(category?.showInHeader ?? true);
  const [showOnHomepage, setShowOnHomepage] = useState(category?.showOnHomepage ?? true);
  const [showInFooter, setShowInFooter] = useState(category?.showInFooter ?? false);
  const [showInSearch, setShowInSearch] = useState(category?.showInSearch ?? true);
  const [seoTitle, setSeoTitle] = useState(category?.seoTitle || "");
  const [seoDescription, setSeoDescription] = useState(category?.seoDescription || "");
  const [imageTestError, setImageTestError] = useState("");

  // Auto-slugify when name changes (unless slug is manually customized)
  function handleNameChange(e) {
    const newName = e.target.value;
    setName(newName);
    if (!isSlugLocked) {
      setSlug(slugifyCategory(newName));
    }
  }

  function handleSlugChange(e) {
    setIsSlugLocked(true);
    setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""));
  }

  const liveUrl = `https://store.example.com/category/${parentSlug ? `${parentSlug}/` : ""}${slug || "collection-handle"}`;

  async function handleSubmit(e) {
    e.preventDefault();
    const finalSlug = slug.trim() || slugifyCategory(name);
    const payload = {
      id: category?.id,
      name: name.trim(),
      slug: finalSlug,
      parentSlug: parentSlug.trim() || null,
      description: description.trim(),
      image: image.trim(),
      imageAlt: imageAlt.trim() || name.trim(),
      status,
      sortOrder: Number(sortOrder) || 100,
      showInHeader,
      showOnHomepage,
      showInFooter,
      showInSearch,
      seoTitle: seoTitle.trim(),
      seoDescription: seoDescription.trim(),
    };

    await onSave(payload);
  }

  return (
    <div className="shopifyCategoryModalOverlay" onClick={() => !saving && onClose()}>
      <div
        className="shopifyCategoryModal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={isEditing ? `Edit Category: ${category.name}` : parentSlug ? "Add Subcategory" : "Add Main Category"}
      >
        {/* Modal Header */}
        <div className="shopifyCategoryModalHeader">
          <h2>{isEditing ? `Edit Category: ${category.name}` : parentSlug ? "Add Subcategory" : "Add Main Category"}</h2>
          <button
            type="button"
            className="shopifyIconBtn"
            onClick={onClose}
            disabled={saving}
            aria-label="Close category modal"
          >
            <X size={16} />
          </button>
        </div>

        {/* Modal Body */}
        <form id="shopifyCategoryForm" onSubmit={handleSubmit} className="shopifyCategoryModalBody">
          {/* Section 1: Basic Information */}
          <div className="shopifyFormSection">
            <span className="shopifyFormSectionTitle">Basic Information</span>
            <label>
              Category Name *
              <input
                type="text"
                required
                placeholder="e.g. Apparel, Footwear, Accessories"
                value={name}
                onChange={handleNameChange}
              />
            </label>

            <div className="shopifyFormRow">
              <label>
                Parent Collection
                <select
                  value={parentSlug}
                  onChange={(e) => setParentSlug(e.target.value)}
                >
                  <option value="">None (Top-Level Collection)</option>
                  {mainCategories
                    .filter((c) => c.slug !== category?.slug)
                    .map((c) => (
                      <option key={c.slug} value={c.slug}>
                        {c.name}
                      </option>
                    ))}
                </select>
              </label>

              <label>
                Status
                <select value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="Active">Active (Live on store)</option>
                  <option value="Draft">Draft (Admin hidden)</option>
                  <option value="Archived">Archived</option>
                </select>
              </label>
            </div>

            <div className="shopifyFormRow">
              <label>
                URL Handle / Slug
                <input
                  type="text"
                  required
                  placeholder="e.g. summer-apparel"
                  value={slug}
                  onChange={handleSlugChange}
                />
              </label>

              <label>
                Sort Priority (Order)
                <input
                  type="number"
                  min="0"
                  step="5"
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value)}
                  placeholder="100"
                />
              </label>
            </div>

            {/* Live URL Preview Bar */}
            <div className="shopifyUrlPreviewBar">
              <Globe size={13} style={{ flexShrink: 0 }} />
              <span>
                Live URL Preview: <b>{liveUrl}</b>
              </span>
            </div>
          </div>

          {/* Section 2: Visuals & Cover Image */}
          <div className="shopifyFormSection">
            <span className="shopifyFormSectionTitle">Cover Image</span>
            <label>
              Image URL
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  type="text"
                  placeholder="https://... or /brand-mark.svg"
                  value={image}
                  onChange={(e) => {
                    setImage(e.target.value);
                    setImageTestError("");
                  }}
                />
              </div>
            </label>

            {image && (
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 4 }}>
                <img
                  src={image}
                  alt="Preview"
                  style={{
                    width: 60,
                    height: 60,
                    borderRadius: 8,
                    objectFit: "cover",
                    border: "1px solid #e5e8f0",
                    background: "#fafafc",
                  }}
                  onError={() => setImageTestError("Image failed to load. Check URL format.")}
                />
                <div>
                  <b style={{ display: "block", fontSize: 12, color: "#166534" }}>Cover Image Ready</b>
                  <span style={{ fontSize: 11.5, color: "#6a7c70" }}>
                    {imageTestError ? (
                      <span style={{ color: "#b91c1c" }}>{imageTestError}</span>
                    ) : (
                      "This image will display on category cards and collection pages."
                    )}
                  </span>
                </div>
              </div>
            )}

            <label>
              Image Alt Text
              <input
                type="text"
                placeholder="Accessible description for screen readers and SEO"
                value={imageAlt}
                onChange={(e) => setImageAlt(e.target.value)}
              />
            </label>
          </div>

          {/* Section 3: Description & Storefront Placement */}
          <div className="shopifyFormSection">
            <span className="shopifyFormSectionTitle">Description &amp; Storefront Placement</span>
            <label>
              Category Description
              <textarea
                rows={3}
                placeholder="Short SEO-friendly description shown at the top of the category collection page."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>

            <label style={{ marginTop: 4 }}>Storefront Navigation Visibility</label>
            <div className="shopifyCheckboxGroup">
              <label className="shopifyCheckboxLabel">
                <input
                  type="checkbox"
                  checked={showInHeader}
                  onChange={(e) => setShowInHeader(e.target.checked)}
                />
                <span>Header Navigation Menu</span>
              </label>

              <label className="shopifyCheckboxLabel">
                <input
                  type="checkbox"
                  checked={showOnHomepage}
                  onChange={(e) => setShowOnHomepage(e.target.checked)}
                />
                <span>Homepage Curated Section</span>
              </label>

              <label className="shopifyCheckboxLabel">
                <input
                  type="checkbox"
                  checked={showInFooter}
                  onChange={(e) => setShowInFooter(e.target.checked)}
                />
                <span>Footer Collections Link</span>
              </label>

              <label className="shopifyCheckboxLabel">
                <input
                  type="checkbox"
                  checked={showInSearch}
                  onChange={(e) => setShowInSearch(e.target.checked)}
                />
                <span>Search &amp; Filters Filterable</span>
              </label>
            </div>
          </div>

          {/* Section 4: Search Engine Optimization (SEO) */}
          <div className="shopifyFormSection">
            <span className="shopifyFormSectionTitle">Search Engine Optimization (SEO)</span>
            <label>
              SEO Meta Title ({seoTitle.length}/60)
              <input
                type="text"
                maxLength={60}
                placeholder={name ? `${name} | CommerceOS Online Store` : "Category Title for Search Engines"}
                value={seoTitle}
                onChange={(e) => setSeoTitle(e.target.value)}
              />
            </label>

            <label>
              Meta Description ({seoDescription.length}/160)
              <textarea
                rows={2}
                maxLength={160}
                placeholder={
                  description || "Explore curated collections on CommerceOS with fast delivery."
                }
                value={seoDescription}
                onChange={(e) => setSeoDescription(e.target.value)}
              />
            </label>

            {/* Google SERP Preview Box */}
            <div className="shopifyGooglePreview">
              <span className="shopifyGoogleUrl">{liveUrl}</span>
              <span className="shopifyGoogleTitle">
                {seoTitle || (name ? `${name} | CommerceOS` : "Collection Title | CommerceOS")}
              </span>
              <span className="shopifyGoogleDesc">
                {seoDescription ||
                  (description ? description.slice(0, 150) : "Explore curated collections on CommerceOS with fast delivery.")}
              </span>
            </div>
          </div>
        </form>

        {/* Modal Footer */}
        <div className="shopifyCategoryModalFooter">
          <button
            type="button"
            className="shopifySecondaryBtn"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </button>
          <button
            type="submit"
            form="shopifyCategoryForm"
            className="shopifyPrimaryBtn"
            disabled={saving}
          >
            {saving ? (
              <>
                <Loader2 size={15} className="animate-spin" />
                <span>Saving Category...</span>
              </>
            ) : (
              <>
                <Save size={15} />
                <span>{isEditing ? "Update Category" : "Save Category"}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
