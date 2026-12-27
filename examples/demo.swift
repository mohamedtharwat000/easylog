let numbers = [3, 5, 7, 11]
let total = numbers.reduce(0, +)

print("numbers = \(numbers)")
print("sum = \(total)")
print("average = \(Double(total) / Double(numbers.count))")

for (index, number) in numbers.enumerated() {
    print("numbers[\(index)] = \(number)")
}
