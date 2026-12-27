/* EasyLog C demo — printf output appears inline on the line that ran it. */
#include <stdio.h>

int main(void) {
  int prices[] = { 12, 18, 7 };
  int total = 0;
  for (int i = 0; i < 3; i++) {
    total += prices[i];
  }
  printf("total: %d\n", total);
  return 0;
}
