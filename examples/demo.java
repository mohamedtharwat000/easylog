import java.util.ArrayList;
import java.util.List;

public class Main {
    public static void main(String[] args) {
        List<Integer> numbers = new ArrayList<>(List.of(3, 5, 7, 11));

        int total = 0;
        for (int n : numbers) {
            total += n;
        }

        System.out.println("numbers = " + numbers);
        System.out.println("sum = " + total);
        System.out.println("average = " + (total / (double) numbers.size()));
    }
}
