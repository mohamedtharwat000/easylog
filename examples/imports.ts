// Local TypeScript imports work too: relative imports are resolved and run
// without a build step.
import { distance, unit } from "./math";

const origin = { x: 0, y: 0 };
const point = { x: 3, y: 4 };
const d = distance(origin, point);

console.log("distance:", d, "unit:", unit);
