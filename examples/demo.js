// Plain JavaScript works too — no build step or config needed.
// Only what you console.log is shown by default.
const fruits = ["apple", "banana", "cherry"];
const counts = { apple: 3, banana: 5, cherry: 2 };
const entries = fruits.map((fruit) => [fruit, counts[fruit]]);
const total = Object.values(counts).reduce((sum, n) => sum + n, 0);

console.log("entries:", entries);
console.log("total fruit:", total);

setTimeout(() => console.log("This timer callback logs after 500ms"), 500);
