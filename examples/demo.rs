fn main() {
    let numbers = vec![3, 5, 7, 11];

    let total: i32 = numbers.iter().sum();
    println!("numbers = {:?}", numbers);
    println!("sum = {total}");
    println!("average = {:.2}", total as f64 / numbers.len() as f64);

    for (index, number) in numbers.iter().enumerate() {
        println!("numbers[{index}] = {number}");
    }
}
