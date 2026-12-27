// EasyLog C++ demo — std::cout output appears inline as you type.
#include <iostream>
#include <string>
#include <vector>

int main() {
  std::vector<int> prices = { 12, 18, 7 };
  int total = 0;
  for (int price : prices) {
    total += price;
  }
  std::string label = "total";
  std::cout << label << ": " << total << std::endl;
  return 0;
}
