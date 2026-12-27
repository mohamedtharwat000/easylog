package main

import (
	"fmt"
	"strings"
)

func main() {
	numbers := []int{3, 5, 7, 11}
	total := 0
	for _, n := range numbers {
		total += n
	}

	fmt.Println("numbers =", numbers)
	fmt.Println("sum =", total)
	fmt.Println(strings.Repeat("-", 12))
	for i, n := range numbers {
		fmt.Printf("numbers[%d] = %d\n", i, n)
	}
}
