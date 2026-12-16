{
  description = "Benchmark fixture: deep module imports and custom option types";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
  outputs = { self, nixpkgs }: {
    nixosConfigurations.host = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      # Each layer imports the one before it, so the chain is eight deep.
      # The path literal `./layers/./layer-N.nix` is resolved against THIS
      # file, which an interpolated string is not.
      modules = [ ./configuration.nix ] ++ (map (i: import ./layers/./layer-${toString i}.nix) [ 1 2 3 4 5 6 7 8 ]);
    };
  };
}
