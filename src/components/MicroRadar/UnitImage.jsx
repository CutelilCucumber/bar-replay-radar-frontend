import { getUnitImageUrl } from "../../utils/mapImages.js";
import { unitName } from "../../utils/microRadar.js";

const FALLBACK_UNIT_IMAGE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect fill='%23333' width='64' height='64'/%3E%3Ctext x='32' y='38' font-size='10' fill='%23666' text-anchor='middle' font-family='monospace'%3E?%3C/text%3E%3C/svg%3E";

function onUnitImageError(e) {
  if (e.currentTarget.dataset.fallback === "1") return;
  e.currentTarget.dataset.fallback = "1";
  e.currentTarget.src = FALLBACK_UNIT_IMAGE;
}

export function UnitImage({ defName, className }) {
  return (
    <img
      src={getUnitImageUrl(defName)}
      alt={unitName(defName)}
      className={className}
      loading="lazy"
      onError={onUnitImageError}
    />
  );
}
