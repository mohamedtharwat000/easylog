#!/usr/bin/env bash
# EasyLog Bash demo — echo output appears inline as you type.
# Runs in bashkit's sandboxed virtual filesystem (/home/user).

prices=(12 18 7)
total=0
for price in "${prices[@]}"; do
  total=$((total + price))
done
echo "prices: ${prices[*]}"
echo "total: $total"

count=0
for fruit in apple banana cherry; do
  count=$((count + 1))
  echo "$count. $fruit"
done

greet() {
  local name="$1"
  echo "hello, $name!"
}
greet "Ada"

printf '%s\n' "one two three" | tr ' ' '-' | tr 'a-z' 'A-Z'
