import type { ComponentProps } from "react";

/** A markdown table in its own scroll box, so a wide or long one scrolls there and not the page (`.md-table-wrap`). */
export function MdTable({ node: _node, ...props }: ComponentProps<"table"> & { node?: unknown }) {
  return (
    <div className="md-table-wrap">
      <table {...props} />
    </div>
  );
}
