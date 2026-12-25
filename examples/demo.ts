// Quokka for Zed demo — console logs appear inline as you type.
// (Set "showValues": true in settings to also show automatic value probes.)
interface User {
  name: string;
  langs: string[];
}

const user: User = { name: "Ada", langs: ["TypeScript", "Rust", "JavaScript"] };
const numbers = [1, 2, 3, 4, 5];
const doubled = numbers.map((n) => n * 2);
const total = doubled.reduce((sum, n) => sum + n, 0);

console.log(`Hello, ${user.name}!`);
console.log("doubled:", doubled);
console.log("total:", total);

setTimeout(() => {
  console.log("…and this log appears asynchronously after 400ms");
  console.log("user.langs.length =", user.langs.length);
}, 400);

function greet(name: string): string {
  return `Hi ${name}`;
}

greet("Zed");
