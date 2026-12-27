<?php
// EasyLog PHP demo — echo / print output appears inline as you type.
// Runs in php-wasm (PHP 8.4); the opening <?php tag is optional.

$prices = [12, 18, 7];
$total = array_sum($prices);
echo "prices: " . implode(", ", $prices) . "\n";
echo "total: $total\n";

function greet(string $name): string
{
    return "hello, $name!";
}
echo greet("Ada") . "\n";

$fruits = ["apple" => 3, "banana" => 5, "cherry" => 2];
foreach ($fruits as $fruit => $count) {
    echo "$fruit: $count\n";
}
printf("average: %.2f\n", $total / count($prices));
