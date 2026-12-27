-- EasyLog Lua demo — print output appears inline as you type.
-- (Set "showValues": true in settings to also show automatic value probes.)

local fruits = { "apple", "banana", "cherry" }
local counts = { apple = 3, banana = 5, cherry = 2 }
local total = 0

for _, fruit in ipairs(fruits) do
  total = total + counts[fruit]
  print("fruit:", fruit, counts[fruit])
end

local doubled = {}
for index, value in ipairs({ 1, 2, 3, 4, 5 }) do
  doubled[index] = value * 2
end

print("total:", total)
print("doubled:", doubled)
